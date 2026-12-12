# Install and run Ratel

Every way to install Ratel, and how to run it on a server. The [README](../../README.md) has the
short version. To send your agent's traces once it runs, see [Sending data](sending-data.md).

**You need** Docker with Compose 2.24 or later, network access to pull images, about 5 GB of free disk in the Docker VM (the app and Postgres images take under 1 GB, the optional demo image 1.2 GB more, plus your data) and 4 GB of RAM for Docker (8 GB is comfortable). There is no build on your machine.

## What runs

Ratel runs as one application and one Postgres database, and it needs nothing else:

- **Console:** the pages you read and act on. See [The console](../console.md).
- **Ingest and catalog APIs:** OTLP traces and logs, SDK events, catalog pull, skills and intent graph sync, authenticated with per-project API keys.
- **Background jobs:** a durable queue in Postgres, drained every minute. The `worker` container runs the jobs, from the same image as the console (one container does both when `APP_ROLE` is unset). There is no separate scheduler to run.
- **Readings:** what Ratel works out from the traffic, as jobs over a ledger of your agent's turns: Agent health signals, workflows and self-corrections, topics, intent clusters and the intent graph, the tool explorer, and match quality.

## One command

```sh
curl -fsSL https://raw.githubusercontent.com/ratel-ai/ratel/main/install.sh | sh
```

The installer works on macOS and Linux, on your machine or on a cloud VM. It checks Docker, Compose, RAM and disk, clones the repo at the latest release into `~/ratel` (`/opt/ratel` as root), creates `.env` with random secrets, pulls the published image of that release, starts the stack and waits for `/api/health`. On a Linux server with no Docker it offers to install Docker with Docker's `get.docker.com` script. On a cloud VM it prints the `ssh -L` tunnel command to reach the console. Run it again to upgrade: it pulls the image of the latest release and restarts. This also upgrades an install that was built from source. It keeps the data volume and the values in your `.env` (it sets `RATEL_VERSION` and `COMPOSE_FILE`), and it stops if the checkout has local changes or is newer than the release.

Options, after `sh -s --`: `--version <X.Y.Z>` (default: the latest release; `edge` is the last build of `main`), `--ref <branch|sha>` (build that from source instead, about 5 minutes), `--dir <path>`, `--yes` (ask nothing) and `--demo` (load the demo data). For example:

```sh
curl -fsSL https://raw.githubusercontent.com/ratel-ai/ratel/main/install.sh | sh -s -- --yes --demo
```

On a server with a public IP, `--access public` puts [Caddy](https://caddyserver.com) in front of the console, on ports 80 and 443, with a Let's Encrypt certificate and a login (basic auth, user `ratel`). The password is new and printed once. `--domain <name>` sets the site name (default `<public-ip>.sslip.io`), `--tls internal` uses Caddy's own CA in place of Let's Encrypt, and `--auth-hash <bcrypt>` sets the password's hash. The routes that SDKs and MCP clients call with project API keys (`/v1`, `/v2`, `/api/v1`, `/api/v2`, `/api/mcp`), the two routes that Slack calls with signed requests (`/api/integrations/slack/events` and `/api/integrations/slack/interactions`) and `/api/health` pass without the login. A rerun keeps the mode, and `--access private` turns Caddy off. The installer writes `Caddyfile` and adds `docker-compose.caddy.yml` to `COMPOSE_FILE` in `.env`, so every `docker compose` command in the directory includes Caddy. The containers restart after a reboot.

## Deploy to your cloud

From your laptop, one command creates a VM in your cloud and installs Ratel on it:

```sh
curl -fsSL https://raw.githubusercontent.com/ratel-ai/ratel/main/deploy.sh | sh
```

`deploy.sh` finds the cloud you are logged in to: AWS (`aws sts get-caller-identity`), Google Cloud (the account and project of `gcloud`), Azure (`az account show`), DigitalOcean (`DIGITALOCEAN_TOKEN` or `doctl`) or Hetzner (`HCLOUD_TOKEN` or `hcloud`). With several, it asks, or takes `--cloud`. It uses [OpenTofu](https://opentofu.org) (`tofu`), or Terraform when OpenTofu is not installed. It creates one Ubuntu 24.04 LTS VM with 2 vCPU or more, 8 GB of RAM and 30 GB of disk or more, a firewall, a static IP and a dedicated SSH key. It shows the plan and a rough monthly cost per size, and asks before it creates anything. Then it follows the install and prints how to open the console. The modules are in [deploy/terraform/](../../deploy/terraform/).

There are two access modes:

- **`--access public`** (default): Caddy with TLS and a login, as above. Ports 80 and 443 are open to all, or only to the `--allow-cidr` ranges (for example a VPN), and then Caddy uses its own CA because Let's Encrypt cannot reach port 80. SSH is open only to your current IP. The certificate is for `--domain`, or for `<ip>.sslip.io` with no domain. The login password is printed once, and stays only on your laptop, in `~/.ratel/deploy/<name>/login`.
- **`--access private`**: no web port. SSH is open to your current IP and the `--allow-cidr` ranges, and you reach the console through a tunnel: `ssh -i ~/.ratel/deploy/ratel/id_ed25519 -N -L 3000:127.0.0.1:3000 ratel@<ip>`.

Other options, after `sh -s --`: `--region`, `--size`, `--name` (default `ratel`, for more than one deploy), `--version` or `--ref` (passed to `install.sh`; the default is the latest release), `--iac terraform|tofu` and `--yes`. The state, the SSH key and the password stay on your laptop in `~/.ratel/deploy/<name>/` (owner-only), so the other commands need no flags:

```sh
curl -fsSL https://raw.githubusercontent.com/ratel-ai/ratel/main/deploy.sh | sh -s -- status
curl -fsSL https://raw.githubusercontent.com/ratel-ai/ratel/main/deploy.sh | sh -s -- up   # upgrade to the latest release
curl -fsSL https://raw.githubusercontent.com/ratel-ai/ratel/main/deploy.sh | sh -s -- destroy
```

`up` on an existing deploy upgrades it: it reruns `install.sh` on the VM over SSH with `--version`, or with the latest release. A deploy made with `--ref <branch>` stays on that branch. If your IP changed, it first opens SSH to the new one. `destroy` deletes the VM, its disk with all Ratel data and its IP, then the local state. Back up first (see [On a server](#on-a-server)).

## One-click deploy

Each button opens your cloud's console with Ratel's template, in your account. Nothing is created until you confirm there. The VM runs `install.sh`, as `deploy.sh` does, in the public mode (Caddy with TLS and a login for user `ratel`, with the password that you type) or in the private mode (no web port, an SSH tunnel). The template's version parameter (default `latest`) sets the release; its ref parameter builds a branch or commit from source instead.

| Cloud | Button | What it opens |
|---|---|---|
| AWS | <img src="../assets/readme/logo-aws.svg" height="16" alt="" align="absmiddle"> [Deploy on AWS](https://console.aws.amazon.com/cloudformation/home#/stacks/quickcreate?templateURL=https%3A%2F%2Fratel-public-templates.s3.amazonaws.com%2Fcloudformation%2Fratel.yaml&stackName=ratel) | CloudFormation quick-create, with [deploy/cloudformation/ratel.yaml](../../deploy/cloudformation/ratel.yaml) (default VPC, `t3.large`, Elastic IP) |
| Azure | <img src="../assets/readme/logo-azure.svg" height="16" alt="" align="absmiddle"> [Deploy on Azure](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2Fratel-ai%2Fratel%2Fmain%2Fdeploy%2Fazure%2Fazuredeploy.json) | A custom deployment, with [deploy/azure/azuredeploy.json](../../deploy/azure/azuredeploy.json) (its own network, `Standard_B2ms`, static IP) |
| Google Cloud | <img src="../assets/readme/logo-gcp.svg" height="16" alt="" align="absmiddle"> [Deploy on Google Cloud](https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=https%3A%2F%2Fgithub.com%2Fratel-ai%2Fratel&cloudshell_git_branch=main&cloudshell_tutorial=deploy%2Fcloudshell%2Ftutorial.md&show=terminal) | Cloud Shell, with a [tutorial](../../deploy/cloudshell/tutorial.md) that runs `./deploy.sh up --cloud gcp` |

The password is in the user data of the VM (AWS) or in its custom data (Azure), base64-encoded. Anyone who can read the VM's configuration in your account can read it. Use `deploy.sh` when that matters: it gives the VM only the hash.

## On your machine

The manual steps:

```sh
git clone https://github.com/ratel-ai/ratel.git
cd ratel
docker compose up -d --wait
```

This pulls `ratelai/ratel` at `RATEL_VERSION`: the value in `.env`, else the default in `docker-compose.yml`, which each release sets. Open `http://localhost:3000`.

With no configuration, the console, ingest, the MCP server and the sample project work, and the readings that need a model report themselves skipped. Some parts need settings in `.env`:

| To use | Set |
|---|---|
| Model-backed readings (names, fix drafts, the analyst) | A model key, such as `ANTHROPIC_API_KEY` (see [`.env.example`](../../.env.example)) |
| Slack alerts | `RATEL_SECRET_KEY` |
| The Slack app, GitHub repositories | `RATEL_SECRET_KEY` and an `https` address. See [GitHub and Slack](../console.md#github-and-slack). |
| The proactive agent, sandboxes and the other experimental features | A switch. See [Experimental features](../console.md#experimental-features). |

A variable exported in your shell wins over `.env` for the values that `docker-compose.yml` reads: `RATEL_VERSION`, `RATEL_PORT`, `RATEL_DB_PORT`, `POSTGRES_PASSWORD`, `RATEL_ORG_NAME` and `TRACE_SIGNALS_HASH_SALT`. Check with `docker compose config` when the version or a port is not the one you expect.

To run your own changes, build from the checkout with the override file:

```sh
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build --wait
```

Or put `COMPOSE_FILE=docker-compose.yml:docker-compose.build.yml` in `.env`, and each `docker compose` command uses it.

If port 3000 or 5432 is taken, set `RATEL_PORT` and `RATEL_DB_PORT` in `.env` (copy `.env.example`) and set `BASE_URL` to the address you open, such as `http://localhost:3950`. The console's snippets and the demo's links use `BASE_URL`.

If `docker compose up --wait` fails, read `docker compose logs db web worker`. A full Docker disk shows up only in the `db` log (`No space left on device`). On a small machine the worker can report unhealthy for the first minutes after a restart, while it catches up on queued jobs; it usually settles by itself.

## The image alone

Each release publishes the image `docker.io/ratelai/ratel` for linux/amd64 and linux/arm64, tagged with its version (such as `0.14.0`), its minor (`0.14`) and `latest`. `edge` follows `main`. The image needs a Postgres 16 database:

```sh
docker run -d -p 127.0.0.1:3000:3000 \
  -e DATABASE_URL=postgres://ratel:ratel@<db-host>:5432/ratel -e DATABASE_SSL=disable \
  -e DATABASE_MIGRATE_ON_BOOT=1 ratelai/ratel:0.14
```

Without `APP_ROLE`, the one container serves the console and runs the jobs. `GET /api/health` answers `200` when it is ready. [RELEASING.md](../../RELEASING.md) tells how releases and images are made.

## Models

Model keys are optional. With no key, Ratel makes no outbound model call. The readings that need a model report themselves skipped, workflows keep their tool-order names, and topics are named from their own asks.

You choose who serves the models, in the environment. `MODEL_PROVIDER` names the vendor of the text models: Claude (the default), OpenAI, Google Cloud, Amazon Bedrock, a gateway (OpenRouter or Vercel AI Gateway), or a server you run (Ollama, llama.cpp, LiteLLM, or any chat completions server). `DECISION_PROVIDER` names the vendor of the decision model, and `EMBEDDING_BASE_URL` the embeddings server. A named vendor is used or nothing is, and a key goes only to its own vendor. The settings are in [`.env.example`](../../.env.example), and the vendors and their models in the [model kit's README](../../web/src/lib/readings/models/README.md). Organization settings > Models shows what is set up and why a model is off. The [proactive agent](../console.md#proactive-agent) is the exception: it runs on Claude only, through `ANTHROPIC_API_KEY` or Amazon Bedrock.

## First steps

1. In the console, open **Settings > API keys** and create a key. It is shown once.
2. Send a first trace. The same page has a snippet for each way in: **Existing OTel exporter**, **TypeScript**, **Python** and **curl**, each with your endpoint. Set `RATEL_API_KEY` to the key. On a new project's **Overview**, until the first data arrives, **Send a test trace** checks the key, `BASE_URL` and your proxy from the server. [Sending data](sending-data.md) covers the endpoints, the limits, the OpenTelemetry Collector and which attributes fill which pages.
3. To let an agent query Ratel, connect it over MCP: `POST <BASE_URL>/api/mcp` with `Authorization: Bearer <project key>`. The console's **Integrations** page has copy-paste setup for Claude Code, Claude Desktop, Cursor and VS Code, for example `claude mcp add --transport http ratel <BASE_URL>/api/mcp --header "Authorization: Bearer $RATEL_API_KEY"`. Details are in [web/src/lib/mcp/README.md](../../web/src/lib/mcp/README.md).

## Explore with demo data (optional)

```sh
docker compose --profile demo run --rm demo
```

A fresh install seeds this sample project, Site Copilot, by itself the first time the console opens with no project: 30 days of agent activity, marked as sample data, seeded once per organization (deleting it does not bring it back). Some pages fill in over the next couple of minutes. This command replaces it with a fresh copy, or restores it after a delete.

## On a server

> **The console has no login.** Anyone who reaches it is an admin. Ratel binds to `127.0.0.1` only: keep it behind your own proxy with authentication and TLS.

The [one-command installer](#one-command) does the steps below for you, with random secrets. With `--access public` it also sets up the proxy (Caddy). Then set `RATEL_ORG_NAME` and `BASE_URL` in `.env` and run it again. By hand:

```sh
git clone https://github.com/ratel-ai/ratel.git
cd ratel
cp .env.example .env
```

Set these in `.env` **before the first start**. Generate each secret with `openssl rand -hex 32`:

```sh
RATEL_ORG_NAME=Acme
BASE_URL=https://ratel.example.com
POSTGRES_PASSWORD=<generated>
TRACE_SIGNALS_HASH_SALT=<generated>
RATEL_SECRET_KEY=<generated>
```

Then start it with `docker compose up -d --wait`. Point your proxy at `127.0.0.1:3000`, and configure it so that:

- `/v1`, `/v2`, `/api/v1`, `/api/v2` and `/api/mcp` pass through without your login, because the SDKs and MCP clients authenticate with API keys (bearer project keys). `/api/health` can pass too, for your monitor.
- `/api/integrations/slack/events` and `/api/integrations/slack/interactions` pass through without your login when you use the Slack app. Slack signs each request, and Ratel checks the signature. GitHub's webhook is under `/api/v1`, so it passes already.
- Everything else requires your login. That includes `/api/cron/drain`, which only matters if you set `RATEL_CRON=external`; it takes `CRON_SECRET` as a bearer, so give your scheduler that route and nothing else.
- It preserves `Host` or sets `X-Forwarded-Host`, otherwise console actions fail.

Model keys are optional, and so is the vendor of each kind of model (`MODEL_PROVIDER`, `DECISION_PROVIDER`, `EMBEDDING_BASE_URL`). Every field is explained in `.env.example`.

**TLS.** Terminate it at the proxy and keep `BASE_URL` on the `https://` address, since the console's snippets are built from it.

**Backups.** All state is in the Postgres volume (`ratel_pgdata`). Dump it with `docker compose exec -T db pg_dump -U ratel ratel > ratel.sql`, and restore into an empty database with `docker compose exec -T db psql -U ratel ratel < ratel.sql`. Keep `.env` too: a lost `TRACE_SIGNALS_HASH_SALT` splits old hashes from new, and a lost `RATEL_SECRET_KEY` cannot open the stored Slack secrets.

**Upgrades.** Rerun the installer. By hand: check out the release's tag, set `RATEL_VERSION` in `.env` to the same version and run `docker compose up -d --wait`. The volume stays, also when the running version was built from source: its old `ratel-web` and `ratel-worker` images can then be deleted. Migrations run on boot and only add to the schema, so a rollback means restoring the dump you took before the upgrade and running the earlier version.

## Everyday commands

```sh
docker compose up -d --wait            # start, or move to a new RATEL_VERSION; migrations run on boot
docker compose down                    # stop, keeping your data
docker compose logs -f web worker      # follow the logs
docker compose down --volumes          # stop and DELETE ALL DATA
```

Two containers run the app from the same image: `web` serves the console and the API and only queues background work, and `worker` runs it (analysis, sweeps, model calls), so a slow job never holds up a request. To run everything in one container instead, start the image without `APP_ROLE`.

`POSTGRES_PASSWORD` is read only when the database is first created. Changing it later means deleting the data with the last command.

ClickHouse, the coming store of telemetry ([ADR-0025](../adr/0025-telemetry-in-clickhouse.md)), is optional for now. `docker compose -f docker-compose.yml -f docker-compose.clickhouse.yml up -d --wait` starts it next to Postgres, and `web` migrates it at boot. It sets `CLICKHOUSE_URL`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` and `CLICKHOUSE_DATABASE` for `web` and `worker`; `CLICKHOUSE_PASSWORD` and `RATEL_CLICKHOUSE_PORT` (8123) come from `.env`. Nothing reads or writes it yet.
