# 31. The Kafka client moves from KafkaJS to confluent-kafka-javascript

## Status

Accepted. Changes the client of [ADR-0010](0010-kafka-ingest.md). Everything else in ADR-0010 stays:
the envelope, the queue port, the topics, the consumer groups, the retry and dead-letter rules, and the
two switches `INGEST_QUEUE` and `INGEST_KAFKA_WRITE`.

## Context

ADR-0010 put the producer and the consumer in `web/src/lib/ingest/queue/kafka` on KafkaJS 2.2.4. KafkaJS
has had no maintainer since 2023. In production it shows two problems.

**It logs normal rebalances as errors.** PR #752 counted the worker's logs. In 7 days, 9,549 of about
18,000 error logs came from `ingest:kafka`. About 7,100 a week were normal group changes: heartbeats
(4,220), restarts (2,050), rejoins (325), OffsetCommit (247), LeaveGroup (155) and membership crashes
(120). `log-level.ts` now maps these to `warn`. About 2,200 Kafka error lines a week stay: Fetch
timeouts and connection failures.

**When the broker answers late, all consumer groups crash together.** The worker has one group per
topic (9 groups). In each burst, all 9 groups crash in the same second with
`KafkaJSNumberOfRetriesExceeded: Request Fetch… timed out`, and `Response without match` lines follow.
So the broker answered, but more than 8 s late. Some bursts follow an event-loop stall in the worker,
some do not. `TopicsSession` then builds a new consumer 5 s after each crash.

**A local test (2026-12-17)** ran both clients through the same faults. Broker `apache/kafka:3.9.1`
(one node), Node 24. The consumer was set up like ours: one client, one group per topic (9 groups),
`eachBatch`, a manual commit per message, the same timeouts (session 45 s, heartbeat 3 s, request
8 s, retries 4). A separate producer wrote 20 messages a second per topic. Each run watched 50 s
after the fault ended.

| Fault (9 groups) | KafkaJS 2.2.4 | `@confluentinc/kafka-javascript` 1.11.1 |
|---|---|---|
| Event loop blocked 30 s | No crash, no rebalance | No crash, no rebalance |
| Handler blocks 30 s | 8 false Fetch timeouts, recovers | Nothing |
| Event loop blocked 60 s | All 9 groups lose membership, 5 crash with `restart: false`; 51 % consumed at the end | No rebalance, 0 errors, 100 % consumed, resumes in 0.15 s |
| Broker frozen 40 s | All 9 groups crash within 1.2 s, 11 restarts, 43 `Response without match`, 152 error lines; 31 % consumed at the end | 0 crashes, 2 rebalances, 33 error lines; resumes 2.2 s after; 84 % consumed at the end |

The new client runs librdkafka. Its heartbeats and fetches run on background threads, so a blocked
event loop does not stop them. The KafkaJS "consumed" figures of the 60 s case overstate the product's
loss, because the test has no `TopicsSession` recovery.

The limits of the test: one local broker, no TLS or IAM, no production load. The rollout below covers
these.

**A long outage (2026-12-18).** The broker was paused for 90 s under a group of two `confluent`
members (`faults.integration.test.ts`, with `TEST_KAFKA_CONTAINER`). With a 45 s session, new messages
were stored 45.1 s after the broker came back. The broker dropped the old members and waited out
their sessions before the group rebalanced. With the 10 s session of the decision below, they were
stored after 11.0 s, with nothing lost or delivered twice. KafkaJS reads on 0.1 s after the broker
comes back, after crashing and restarting each consumer during the outage.

**Partitions.** The client's KafkaJS-compatible API defaults to the `murmur2_random` partitioner. In the
test, 200 of 200 keys landed in the same partition as with KafkaJS `DefaultPartitioner`. The gateway's
franz-go `StickyKeyPartitioner` uses murmur2 too. So a project's messages stay in one partition, and
the order per project of ADR-0010 holds while both clients write.

## Decision

**The producer and the consumer move to `@confluentinc/kafka-javascript`**, through its
KafkaJS-compatible API (`KafkaJS.Kafka`). The queue port, the envelope and the behaviour of ADR-0010 do
not change.

**One setting picks the client: `INGEST_KAFKA_CLIENT`.** `kafkajs` (the default) or `confluent`. Any
other value refuses to start. `createKafkaClient` reads it, and the writer, the dead-letter producer and
the consumer all use the client it returns. Both clients use the same consumer group names, the same
committed offsets and the same record key. So a switch in either direction is one setting and a restart,
with no data change.

**What moves where on the new client.**

- `acks` and the send timeout go in the producer config, not in each `send`.
- `fromBeginning` and `autoCommit` go in the consumer config. Commits stay manual (`offset + 1`, after
  the handler).
- `heartbeat()` is not needed: librdkafka sends heartbeats on its own thread. The heartbeat timer during
  a handler goes for this client.
- `consumer.events` (the `CRASH` event) and `retry.restartOnFailure` do not exist. A consumer that cannot
  recover is found by another signal and replaced, as `TopicsSession` does today after a crash:
  - a failed connect or run;
  - a fatal error in its logger. The client passes the logger the text only, not the error and its
    code, so the signal is librdkafka's text of `ERR__FATAL` (-150), `Local: Fatal error`. A unit
    test (`fatal.test.ts`) pins that text to the code in the installed client;
  - a stall check: the consumer holds partitions with records past their committed offset, has no
    message in hand, and has stored nothing for 2 minutes. The offsets come from librdkafka's own
    statistics (`statistics.interval.ms`, every 30 s), not from requests to the broker. A first
    version asked the broker through an admin client: on staging (MSK, IAM) each of those requests
    timed out, and each one was a new IAM login. Without statistics yet, the check decides nothing.
- **The session timeout is 10 s, not 45 s.** The 45 s exists for KafkaJS, whose heartbeats stop when the
  event loop stalls. librdkafka heartbeats on its own thread. A slow handler is covered by
  `max.poll.interval.ms` (5 min), not by the session. After a broker outage longer than the session,
  the group drops its old members and rebalances. A shorter session ends that wait sooner (below).
- **Both clients can share a group.** A group runs one assignment protocol that all members support.
  KafkaJS names its round robin `RoundRobinAssigner`, the new client `roundrobin`, so the broker
  refused the second client with `Inconsistent group protocol` while the first had a member. That
  breaks a rolling switch or revert. The KafkaJS consumer now offers both names: a copy of KafkaJS's
  round robin named `roundrobin` first, then `RoundRobinAssigner`. Both encode the standard consumer
  protocol. The broker picks the first name that every member offers. So a new KafkaJS member shares a
  group with an older KafkaJS member (`RoundRobinAssigner`) and with a `confluent` member
  (`roundrobin`). `mixed-group.integration.test.ts` runs these groups in both start orders. A
  `confluent` member and an older KafkaJS member still cannot share a group. So the KafkaJS
  assigner change ships, and runs on every worker, before the first switch.
- MSK IAM: the OAUTHBEARER callback returns the token value, its lifetime and a principal.
- The logger maps broker-down and connection errors to `warn` or `error`, as `log-level.ts` does for
  KafkaJS.

**Rollout.**

1. Build the new client behind `INGEST_KAFKA_CLIENT`. The Kafka integration tests run against a real
   broker once per client, in CI (`kafka-ingest`). The images load the native binary on linux x64 and
   arm64.
2. Deploy the release with the shared KafkaJS assigner, still on `kafkajs`, and let every worker
   restart. Then run the new client locally, then on staging with `INGEST_KAFKA_CLIENT=confluent`.
3. Production only after both pass.
4. KafkaJS is removed after a week in production with no rollback.

Going back at any step is `INGEST_KAFKA_CLIENT=kafkajs` and a restart.

### Alternatives

| Option | Why not |
|---|---|
| Stay on KafkaJS | No maintainer since 2023. The crashes on late Fetches and the event-loop sensitivity are in its design (one thread for heartbeats, fetches and handlers). The log mapping of PR #752 hides noise; it does not fix the crashes. |
| A Go consumer (franz-go, as the gateway uses) | Strong client, and the team knows it from the gateway. But the store (`storeTraceExport`, `storeLogExport`, `storeRuntimeEvents`, the meter, the edition's ports) is TypeScript in this core. A Go consumer would either call back into it over the network, with a new hop and a new failure mode, or port the store, which is two implementations of the largest part of ingest. |
| A JVM consumer (the Apache Java client) | The reference client, but a second runtime in the images and in operations, and the same problem as Go: the store stays in TypeScript. |
| `@platformatic/kafka` | Pure TypeScript and maintained, but young, with little production use, and it shares the event loop with the handlers, which is the weakness the test shows. |
| `@confluentinc/kafka-javascript` | Maintained by Confluent, librdkafka underneath (the same core as most Kafka clients), and a KafkaJS-compatible API, so the change is small and both clients can live side by side behind one setting. Chosen. |

## Consequences

- The images carry a native binary. The package downloads its prebuilt librdkafka in its install
  script, so pnpm must allow that script (`onlyBuiltDependencies`), and the image must be glibc
  (`node:24-trixie-slim` is). Prebuilt binaries exist for linux x64 and arm64.
- Next.js must keep the package out of the bundle (`serverExternalPackages`).
- Until KafkaJS is removed, the Kafka code has two paths. The same integration tests prove both.
  Now removed (below): one path.
- librdkafka writes its own logs and errors. The level mapping of PR #752 needs a twin for the new
  client.
- Heartbeats no longer depend on the event loop. A slow handler still holds its partition, as ADR-0010
  says, but no longer costs the group its membership.

## KafkaJS removed

After a week in production on the new client with no rollback, KafkaJS goes (step 4 of the rollout).
What goes with it:

- `INGEST_KAFKA_CLIENT`. A deployment that still sets it starts and ignores it.
- The KafkaJS producer and consumer, the shared assigner, the heartbeat timer during a handler, and
  the KafkaJS log mapping in `log-level.ts`. The librdkafka mapping stays.
- `mixed-group.integration.test.ts`, and the second leg of the CI job `kafka-ingest`: the Kafka
  suites run once. `partitioner.integration.test.ts` now checks each project's partition against the
  Java client's murmur2 hash, the one the gateway uses, instead of against KafkaJS.
- The test harness (`testKafkaClients`) and the replay script read and create topics with the new
  client's admin, producer and consumer.

**Do not call the admin's group functions right after a broker starts.** In client 1.11.1,
`fetchOffsets` and `describeGroups` end the process with a segmentation fault while the broker still
places its group coordinator. The app makes no such call. The test harness waits until a consumer has
joined a group first. The producer, the consumer and the topic calls do not have this fault.

`kafkajs` stays in `ee/package.json` only: the Cloud edition's migration tools (outside this
repository) still import it. It goes from there when they move to the new client.

A KafkaJS worker from before this record offers only `RoundRobinAssigner`. While one is in a group, a
new worker waits to join (`Inconsistent group protocol`). `docs/self-hosting/kafka.md` says how to
upgrade.
