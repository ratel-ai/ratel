# Ratel for production on AWS

Two launches on AWS for a Ratel that holds real traffic. Both use one CloudFormation template,
[deploy/cloudformation/ratel-production.yaml](../../deploy/cloudformation/ratel-production.yaml), in
your own account. To try Ratel on one VM first, use the [one-click deploy](install.md#one-click-deploy).

| Launch | What it adds | Link |
|---|---|---|
| Production | ECS, RDS Postgres, one ClickHouse server | [Launch production on AWS](https://console.aws.amazon.com/cloudformation/home#/stacks/quickcreate?templateURL=https%3A%2F%2Fratel-public-templates.s3.amazonaws.com%2Fcloudformation%2Fratel-production.yaml&stackName=ratel-production) |
| Production with Kafka | The same, and Amazon MSK as the ingest queue | [Launch production with Kafka on AWS](https://console.aws.amazon.com/cloudformation/home#/stacks/quickcreate?templateURL=https%3A%2F%2Fratel-public-templates.s3.amazonaws.com%2Fcloudformation%2Fratel-production.yaml&stackName=ratel-kafka&param_Kafka=true) |

The link opens CloudFormation's quick-create page. Nothing is created until you confirm there. You
tick one box, "I acknowledge that AWS CloudFormation might create IAM resources": the stack makes
the roles of its own tasks and servers.

**You need** a Ratel release from 0.15.0. Older releases have no console sign-in and no ClickHouse,
and this stack puts the console on a public load balancer, so the template refuses them.

## What the stack creates

- **A network of its own:** a VPC with two public subnets (the load balancer and a NAT gateway) and
  two private subnets (everything else). Nothing but the load balancer has a public address.
- **The app on ECS Fargate:** `web` (2 tasks by default) serves the console and the APIs, and one
  `worker` runs the jobs, from the image `ratelai/ratel` ([ADR-0005](../adr/0005-background-worker.md)).
  Each `web` task migrates Postgres and ClickHouse at its start; the worker never does.
- **Postgres on RDS:** version 16, encrypted, with 7 days of backups.
- **ClickHouse on one EC2 server:** the store of the telemetry tables
  ([ADR-0025](../adr/0025-telemetry-in-clickhouse.md)), with its data on a disk of its own. RQL
  reads it (`FF_RQL_CLICKHOUSE=1`). A snapshot of the disk is taken each day and kept for 7 days.
- **A load balancer:** HTTPS with a certificate when you give a domain, HTTP only without one.
- **Secrets in Secrets Manager**, made by the stack: the database and ClickHouse passwords, the
  hash salt, the secret key and the first admin's password. You type none of them.
- **With Kafka:** an Amazon MSK cluster of two brokers, with IAM login over TLS. The `web` task
  creates the topics `ratel-ingest` and `ratel-ingest-dead-letters` before it starts, the routes
  publish each accepted request, and the worker stores it ([Kafka as the ingest queue](kafka.md)).
  No gateway is needed.

## Launch

1. Open one of the two links, signed in to your AWS account, in the region you want.
2. Set **AdminEmail**. Every other value has a default.
3. For HTTPS, set **Domain** and **HostedZoneId** (a public Route 53 zone of yours that holds the
   domain). Without them the console answers on HTTP only, on the load balancer's own name: use
   that for a first look, not for real data.
4. Tick the IAM box and choose **Create stack**. It takes about 20 minutes, and about 30 more with
   Kafka. The stack reports `CREATE_COMPLETE` only when `web` is healthy behind the load balancer.
5. Open the output **Url**. Sign in as **AdminEmail**, with the password that the output
   **AdminPassword** links to in Secrets Manager ("Retrieve secret value").

To send your agent's traces, see [Sending data](sending-data.md): the base URL is the output **Url**.

## Settings

The template sets what the stack needs. For a setting it does not have (a model key, Slack, an
OIDC sign-in: [every setting](../settings.md)), add it to the task definitions `<stack>-web` and
`<stack>-worker` in a copy of the template, as an `Environment` value or, for a secret, as a
Secrets Manager secret in `Secrets`.

## Upgrade

Update the stack with a newer **Version** (X.Y.Z). ECS starts the new `web` tasks, waits for them
to be healthy, then stops the old ones, so the console stays up. A rollout that does not become
healthy goes back to the release that ran before. Migrations only add to the schema, so a
rollback of the data means a restore.

`edge` follows `main` and is not pinned: an update with the same value pulls nothing new.

## Backups and what a delete leaves

| Data | Backup | When you delete the stack |
|---|---|---|
| Postgres | RDS automated backups, 7 days | A final snapshot stays |
| ClickHouse | A snapshot of its disk each day, 7 days | A final snapshot of the disk stays |
| Secrets | None | Deleted after Secrets Manager's recovery window |

Delete the final snapshots by hand when you do not need them. Keep a copy of the secrets
`HashSalt` and `SecretKey` if you may restore the data elsewhere: a lost hash salt splits old
hashes from new, and a lost secret key opens no stored Slack secret.

## The ClickHouse server

- It has no SSH port and no public address. Connect with Session Manager:
  `aws ssm start-session --target <the output ClickHouseInstance>`.
- ClickHouse runs in Docker there (`docker logs clickhouse`), with its data in `/var/lib/clickhouse`
  on the data disk.
- Its image is read once, when the stack is created. A later update of the stack keeps the server,
  also when Amazon has published a newer image.
- One server is one copy of the telemetry. Postgres still holds the same rows while
  [ADR-0025](../adr/0025-telemetry-in-clickhouse.md) is not at its last stage, so a lost ClickHouse
  disk can be filled again from Postgres.

## Limits of this template

- One ClickHouse server and, by default, one database instance: a failure of their zone stops the
  install. `DbMultiAz=true` adds a standby database in a second zone.
- Two Kafka brokers keep two copies of each record. For data you cannot lose at all, use three
  brokers in three zones: change the template's `NumberOfBrokerNodes` and subnets.
- Sandboxes and evals need `SANDBOX_SECRETS_KEY` and a VM service
  ([Integrations](integrations.md)): add them as in [Settings](#settings).
