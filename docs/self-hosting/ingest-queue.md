# Choose how a self-hosted Ratel stores ingest

The three ingest routes (`/v1/traces`, `/v1/logs` and `/api/v1/events`) can store what they
accept in one of three ways. All three are supported. You can change from one to another
without losing data (section 5).

| | Direct (default) | Postgres queue | Kafka |
| --- | --- | --- | --- |
| Switch | none | `EXPERIMENTAL_INGEST_QUEUE=1` | `INGEST_KAFKA_WRITE=1` and `INGEST_QUEUE=kafka` |
| Needs to run | Ratel and Postgres | Ratel and Postgres. No extra service | Ratel, Postgres, and a Kafka broker or cluster with two topics that you create |
| Who stores | the request itself | a process that drains `ingest_batches` (`APP_ROLE=all`, `worker` or `persist`) | the worker (`APP_ROLE=worker` or `all`) that reads the topic |
| Answer to a sender | the counts of what was stored, and the rejects | `202`, `{"queued": 1}` (traces, logs) or `{"accepted": 0, "duplicates": 0, "rejected": [], "queued": n}` (events) | `202`, an empty body or `{}` (traces, logs), `{"accepted": n, "duplicates": 0, "rejected": []}` (events) |
| Order | as the requests arrive | none: round robin across projects, several batches at once | per project, one request at a time |
| Retry | none: the sender retries | 5 s, doubling, at most 5 min, up to `INGEST_BATCH_MAX_ATTEMPTS` tries, then `failed` in the table | 1 s, 5 s, 30 s, 120 s, then the dead-letter topic. An outage of Postgres does not count as a try |
| A slow database | slows the senders | does not slow the senders, as long as it accepts writes | does not slow the senders |
| Design | | [ADR 0009](../adr/0009-queued-ingest.md) | [ADR 0010](../adr/0010-kafka-ingest.md) |

Choose:

- **Direct** for a small install, or when you want the counts and errors in each answer.
- **The Postgres queue** when one project's backlog must not slow the other projects and the
  console, and you do not want to run another service. It runs in one process with
  `APP_ROLE=all`.
- **Kafka** when you already run Kafka, need the requests of a project stored in order, or must
  accept telemetry while Postgres is down for longer.

## 1. Direct

Nothing to set. Each request decodes and stores its data before it answers. A bad payload, a
refused trace or a storage error shows in the answer.

**When Postgres is down**, the request fails, and the sender must send it again.

## 2. The Postgres queue

```sh
EXPERIMENTAL_INGEST_QUEUE=1
INGEST_PERSIST_PER_PROJECT=1     # batches of one project stored at once, across all processes; 0: no cap
INGEST_PERSIST_CONCURRENCY=2     # batches one process stores at once
INGEST_BATCH_MAX_ATTEMPTS=5      # tries before a batch is failed
```

| Setting | Default |
| --- | --- |
| `EXPERIMENTAL_INGEST_QUEUE` | off |
| `INGEST_PERSIST_PER_PROJECT` | `1` |
| `INGEST_PERSIST_CONCURRENCY` | `2` |
| `INGEST_BATCH_MAX_ATTEMPTS` | `5` |

The name says experimental, but the queue is a supported choice. The routes check the request and
store its body in the `ingest_batches` table, then answer `202`. A worker decodes and stores
it later. The queue is fair: one project's backlog holds at most `INGEST_PERSIST_PER_PROJECT`
workers, and other projects are stored around it.

Where it is drained, by `APP_ROLE`:

| `APP_ROLE` | Ingest batches |
| --- | --- |
| `all` | stored after the answer, and by the tick's safety-net drain |
| `api`, `ingest` | only queued: run a `worker` or `persist` process too |
| `worker`, `persist` | stored by the ingest lane |

- A request from a shared (publishable) key is stored at once, not queued.
- A batch that fails is tried again until `INGEST_BATCH_MAX_ATTEMPTS`, then marked `failed`. A
  failed batch keeps its body and its error for a week. A batch that cannot be decoded fails at
  once. A batch `running` for 5 minutes is put back in the queue.
- The worker logs `ingest_batch_persisted`, `ingest_batch_retry` and `ingest_batch_failed`, and
  each tick logs `ingest_queue_depth` per project.

**When Postgres is down**, the queue is down too, because it is a table in the same database.
The routes cannot queue the request and answer `500`. The sender must send it again. Batches
that are already queued wait in the table until Postgres is back.

## 3. Kafka

```sh
# The writer (web, or any process that serves the routes)
INGEST_KAFKA_WRITE=1
INGEST_KAFKA_WRITE_TOPIC=ratel-ingest

# The reader (worker, or APP_ROLE=all)
INGEST_QUEUE=kafka
INGEST_KAFKA_TOPICS=ratel-ingest
INGEST_KAFKA_GROUP_ID=ratel-ingest
INGEST_KAFKA_DEAD_LETTER_TOPIC=ratel-ingest-dead-letters

# Both
INGEST_KAFKA_BROKERS=kafka:9092
INGEST_KAFKA_SECURITY=plaintext
# INGEST_KAFKA_REGION=eu-central-1      # iam only
```

| Setting | Default |
| --- | --- |
| `INGEST_KAFKA_WRITE` | off (`true`, `1`, `false` or `0`) |
| `INGEST_KAFKA_WRITE_TOPIC` | none. Required with the writer on |
| `INGEST_QUEUE` | `direct` (`direct` or `kafka`) |
| `INGEST_KAFKA_TOPICS` | none. Put the write topic here |
| `INGEST_KAFKA_GROUP_ID` | `ratel-ingest` |
| `INGEST_KAFKA_DEAD_LETTER_TOPIC` | `ratel-ingest-dead-letters` |
| `INGEST_KAFKA_BROKERS` | none. Required with the writer on |
| `INGEST_KAFKA_SECURITY` | `plaintext` (`plaintext`, `tls` or `iam`) |
| `INGEST_KAFKA_REGION` | none. `iam` only |

The writer publishes each accepted request to the topic, keyed by its project, and answers
`202`. The reader stores what it reads. Neither switch turns on the other: turn on both. The
topics to create, a compose example and the checks are in [Kafka as the ingest
queue](kafka.md).

- A record that keeps failing goes to the dead-letter topic with its reason, and the partition
  moves on. Nothing retries a dead letter by itself.
- A worker with `APP_ROLE=worker` needs `NEXT_MANUAL_SIG_HANDLE=true`, so that a stop finishes
  the record in hand.

**When Kafka is down**, or does not confirm a publish in 10 s, the routes answer `503` with
`Retry-After: 5` and store nothing. They never fall back to a direct store.
**When Postgres is down**, the routes still accept. The records wait on the topic, and the worker
tries them again every 30 s at most, without a limit, until Postgres is back.

## 4. Both queues on

With `EXPERIMENTAL_INGEST_QUEUE=1` and `INGEST_KAFKA_WRITE=1` both set, the writer wins. The
routes publish to Kafka and put nothing in `ingest_batches`. The worker still drains the batches
that `ingest_batches` already holds, so nothing that the Postgres queue accepted is lost.
`web/src/lib/ingest/queue/writer.test.ts` shows it ("both switches: …").

Neither switch reads the other, so you can set both while you move from one queue to the other.

## 5. Switch without losing queued data

Change one switch at a time, and restart the processes that read it. A queued item is stored
only by a process that drains its queue, so keep that process running until its queue is empty.

To see what the Postgres queue still holds:

```sql
select status, count(*) from ingest_batches group by status;
```

It is empty when no row is `queued` or `running`.

**Direct to the Postgres queue.** Set `EXPERIMENTAL_INGEST_QUEUE=1` and restart. With
`APP_ROLE=api` or `ingest`, start a `worker` or `persist` process first.

**The Postgres queue to direct.** Remove `EXPERIMENTAL_INGEST_QUEUE` and restart. The routes stop
queueing at once, and the worker (or `APP_ROLE=all`) keeps draining what is left.

**The Postgres queue to Kafka.**

1. Create the topics ([Kafka](kafka.md), section 2).
2. Set the reader's settings on the worker (or `APP_ROLE=all`) process and restart it.
3. Set `INGEST_KAFKA_WRITE=1` and its topic on the processes that serve the routes, and restart
   them. Keep `EXPERIMENTAL_INGEST_QUEUE=1` for now: the worker drains the old batches (section 4).
4. When no batch is `queued` or `running`, remove `EXPERIMENTAL_INGEST_QUEUE`.

**Kafka to direct, or to the Postgres queue.**

1. Remove `INGEST_KAFKA_WRITE`. For the Postgres queue, set `EXPERIMENTAL_INGEST_QUEUE=1`.
   Restart the processes that serve the routes.
2. Let the worker read the topic to its end: the lag of `INGEST_KAFKA_GROUP_ID` is 0.
3. Remove `INGEST_QUEUE=kafka` and restart the worker.

While you switch, a project's new requests can be stored before its older ones that still wait
in the other queue. Each row is stored once: the ids are the same on both ways.
