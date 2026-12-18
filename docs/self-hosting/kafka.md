# Kafka as the ingest queue of a self-hosted Ratel

By default Ratel stores each request while it answers. You do not need Kafka. If you have Kafka,
Ratel can put it between the ingest routes and the store: the routes publish each accepted request
to a topic and answer at once, and the worker reads the topic and stores what it reads. A slow or
stopped database then does not slow your senders. The design is in
[ADR 0010](../adr/0010-kafka-ingest.md). To compare Kafka with direct ingest and the Postgres queue, and
to switch between them, read [Choose how ingest is stored](ingest-queue.md).

Two switches control this. Each one does one thing:

| Setting | What it does | Default |
| --- | --- | --- |
| `INGEST_KAFKA_WRITE=1` | The writer. `/v1/traces`, `/v1/logs` and `/api/v1/events` publish each accepted request to `INGEST_KAFKA_WRITE_TOPIC`, keyed by its project, and do not store it | off |
| `INGEST_QUEUE=kafka` | The reader. A process with `APP_ROLE=worker` or `all` reads `INGEST_KAFKA_TOPICS` and stores what it reads | `direct` |

`INGEST_QUEUE=kafka` never turns the writer on. With `INGEST_KAFKA_WRITE` unset, the routes store
directly, as without Kafka, and load no Kafka client. To use Kafka as the queue of one install,
turn on both, and put the write topic in `INGEST_KAFKA_TOPICS`. Otherwise nothing reads what the
routes write.

## 1. Settings

Put them in `.env`, or in the `environment` of `web` and `worker`.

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
INGEST_KAFKA_BROKERS=kafka:9092         # comma-separated
INGEST_KAFKA_SECURITY=plaintext         # plaintext, tls, or iam (Amazon MSK)
# INGEST_KAFKA_REGION=eu-central-1      # iam only
```

- `INGEST_KAFKA_WRITE` takes `true`, `1`, `false` or `0`. Any other value stops the app at start.
- With the writer on, the app does not start without `INGEST_KAFKA_BROKERS` or
  `INGEST_KAFKA_WRITE_TOPIC`. The error names the missing variable.
- `EXPERIMENTAL_INGEST_QUEUE` (the Postgres queue of [ADR 0009](../adr/0009-queued-ingest.md))
  does not change the writer. With the writer on, the routes put nothing in the Postgres queue.
  The worker still drains what the Postgres queue holds. Both queues are supported choices: see
  [Choose how ingest is stored](ingest-queue.md).

## 2. Create the topics

The app does not create topics. Create them before you start it:

- The ingest topic. Records are up to 4.1 MB: a request of up to 4,000,000 bytes in its envelope.
  Order holds within a partition, and the record key is the project, so the requests of one
  project are stored in the order they were accepted. More partitions let more workers store
  different projects at the same time.
- The dead-letter topic. A record that keeps failing goes there with its reason, and the
  partition moves on.

```sh
kafka-topics.sh --bootstrap-server kafka:9092 --create --if-not-exists \
  --topic ratel-ingest --partitions 6 --replication-factor 3 \
  --config max.message.bytes=4300000
kafka-topics.sh --bootstrap-server kafka:9092 --create --if-not-exists \
  --topic ratel-ingest-dead-letters --partitions 1 --replication-factor 3 \
  --config max.message.bytes=4300000
```

Use `--replication-factor 1` on a single broker. On a cluster, also set the broker's (or the
topic's) `message.max.bytes` to at least 4300000.

## 3. Compose example with a single-broker Kafka

`docker-compose.kafka.yml` adds a single Kafka broker to the install of the
[README](../../README.md). It creates both topics, then starts `web` as the writer and `worker` as
the reader:

```sh
docker compose -f docker-compose.yml -f docker-compose.kafka.yml up -d --wait
```

Or put `COMPOSE_FILE=docker-compose.yml:docker-compose.kafka.yml` in `.env`, so that every
`docker compose` command uses it. One broker keeps one copy of each record. If you cannot lose
data, use a cluster of three brokers and `--replication-factor 3`.

To run the routes and the worker in one process, set `APP_ROLE=all` with all of the settings in
section 1. A process with `APP_ROLE=worker` needs `NEXT_MANUAL_SIG_HANDLE=true`: then a stop
finishes the record in hand before the process exits. `docker-compose.yml` already sets it.

## 4. What your senders see

With the writer on, the routes answer as the gateway of ADR 0010 does:

| Request | Answer |
| --- | --- |
| Traces or logs, accepted | `202`, with an empty body for protobuf and `{}` for JSON. No `x-ratel-*` headers and no counts |
| SDK events, accepted | `202`, `{"accepted": <events in the batch>, "duplicates": 0, "rejected": []}` |
| Kafka unreachable, or no confirmation in 10 s | `503`, `{"error": "Ingestion is not available. Try again."}`, `Retry-After: 5`. Nothing is stored |

The checks before the publish answer as without Kafka: `401`, `403`, `413`, `415` and `429`.
A project key's (secret key's) trace or log body is published as it arrived. If it cannot be
decoded, it is answered `202` and becomes a dead letter. SDK events that fail validation show
in **Settings › Developer**, not in the answer.

## 5. Check it

1. Send a test trace (see [Sending data](sending-data.md), section 1). It answers `202`.
2. Within a few seconds the trace shows in the console.
3. If it does not, read `docker compose logs worker` for `ingest_message_retried`,
   `ingest_store_unavailable` or `ingest_message_dead_lettered`. Count the records of the
   dead-letter topic:

   ```sh
   docker compose -f docker-compose.yml -f docker-compose.kafka.yml exec kafka \
     /opt/kafka/bin/kafka-get-offsets.sh --bootstrap-server localhost:9092 \
     --topic ratel-ingest-dead-letters
   ```

To turn Kafka off again, remove `INGEST_KAFKA_WRITE` first and restart `web`. Let the worker read
the topic to its end, then remove `INGEST_QUEUE=kafka`.

## 6. Choose the Kafka client, and go back

`INGEST_KAFKA_CLIENT` picks the Kafka client of the writer and the reader
([ADR 0031](../adr/0031-kafka-client-confluent.md)):

| Value | Client |
| --- | --- |
| `kafkajs` (default) | KafkaJS |
| `confluent` | `@confluentinc/kafka-javascript` (librdkafka) |

Both clients use the same consumer groups, the same committed offsets and the same partitioner, so
a project's records go to the same partition with either client. A switch changes no data. It is
this setting and a restart of `web` and `worker`.

### Before the first switch: run a release where both clients can share a group

A group runs one assignment protocol that all of its members support. KafkaJS calls its round robin
`RoundRobinAssigner`. The new client calls it `roundrobin`. Older KafkaJS workers offer only
`RoundRobinAssigner`, so while one of them is in the group, the broker refuses a `confluent`
worker with `Inconsistent group protocol`. The refused worker retries and reads nothing until the
last old worker leaves.

Releases with ADR 0031's shared assigner let a KafkaJS worker offer both names. Such a worker
shares a group with an older KafkaJS worker and with a `confluent` worker. So:

1. Deploy that release with `INGEST_KAFKA_CLIENT=kafkajs` (or unset), and let every worker restart.
2. Only then switch to `confluent`. With more than one worker, a rolling restart is safe: for a
   while, old and new workers are in the same group and read together.

To go back, set `kafkajs` on the same release. Don't go back to a release from before the shared
assigner while a `confluent` worker is still running.

### A long broker outage

A `confluent` worker keeps its group session for 10 s without the broker (KafkaJS: 45 s). After a
longer outage, the broker drops the old members, the group rebalances, and the worker reads on about
10 s after the broker is back. A local test with a 90 s pause measured 11 s. With KafkaJS, each
consumer crashes and restarts during the outage instead. Neither client loses or skips a record.
Records written during the outage wait in the sender (the gateway or the SDK) and are sent again.

### Switch to the other client

1. Set `INGEST_KAFKA_CLIENT` in `.env`, or in the `environment` of `web` and `worker`. To go back
   to KafkaJS, set `INGEST_KAFKA_CLIENT=kafkajs` or remove the line.
2. Restart the worker:

   ```sh
   docker compose up -d --no-deps --wait worker
   ```

   The worker that stops finishes the record in hand and commits it. The new worker joins the same
   group and reads from the committed offset. At most the records in hand when the worker stopped
   are stored again.
3. Restart `web`:

   ```sh
   docker compose up -d --no-deps --wait web
   ```

   While `web` restarts, senders cannot connect for about a second. They send again, as they do for
   a `503`.

You can restart `web` and `worker` in either order. Each process uses its own client, and the
broker sees no difference between them.

### Check it after a switch

1. Each process uses the client you set:

   ```sh
   docker compose exec worker printenv INGEST_KAFKA_CLIENT
   docker compose exec web printenv INGEST_KAFKA_CLIENT
   ```

   The worker log also shows it. Only `confluent` writes lines with a `facility` field, such as
   `"facility":"BINDING"` and `Received rebalance event ... 'Local: Assign partitions'`.
2. Send a test trace (section 5). It answers `202` and shows in the console.
3. The consumer lag goes back to 0. `LAG` is the records not stored yet, per partition:

   ```sh
   docker compose exec kafka /opt/kafka/bin/kafka-consumer-groups.sh \
     --bootstrap-server localhost:9092 --describe --group ratel-ingest
   ```

   With `{topic}` in `INGEST_KAFKA_GROUP_ID`, give the group of each topic.
4. `docker compose logs --since 10m worker` has no `ingest_message_dead_lettered` or
   `ingest_store_unavailable` lines, and the dead-letter topic does not grow (section 5).
