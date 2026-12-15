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

Options, after `sh -s --`: `--version <X.Y.Z>` (default: the latest release; `edge` is the last build of `main`), `--ref <branch|sha>` (build that from source instead, about 5 minutes), `--dir <path>`, `--yes` (ask nothing) and `--demo` (load the demo data, and on a private install print a one-time [demo link](#open-the-demo-without-a-password); a pasted `sh -s — —demo`, with the em dashes that docs and chat apps print, works too, but the other options need their two hyphens). For example:

```sh
curl -fsSL https://raw.githubusercontent.com/ratel-ai/ratel/main/install.sh | sh -s -- --yes --demo
```

On a server with a public IP, `--access public` puts [Caddy](https://caddyserver.com) in front of the console, on ports 80 and 443, with a Let's Encrypt certificate and a login of its own (basic auth, user `ratel`), in front of the console's [sign-in](#sign-in). The password is new and printed once. `--domain <name>` sets the site name (default `<public-ip>.sslip.io`), `--tls internal` uses Caddy's own CA in place of Let's Encrypt, and `--auth-hash <bcrypt>` sets the password's hash. The routes that SDKs and MCP clients call with project API keys (`/v1`, `/v2`, `/api/v1`, `/api/v2`, `/api/mcp`), Slack's two signed callbacks (`/api/integrations/slack/events` and `/api/integrations/slack/interactions`) and `/api/health` pass without the login. A rerun keeps the mode, and `--access private` turns Caddy off. The installer writes `Caddyfile` and adds `docker-compose.caddy.yml` to `COMPOSE_FILE` in `.env`, so every `docker compose` command in the directory includes Caddy. The containers restart after a reboot.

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

On AWS the stack waits for the install: it reports `CREATE_COMPLETE` when Ratel answers, after about 4 minutes, and `CREATE_FAILED` when the install fails. A release with a console sign-in also asks for the first admin: the stack's `AdminEmail`, with a password that the install made. Read it once in the EC2 console (the instance, **Actions › Monitor and troubleshoot › Get system log**, the line `Console: sign in as`), or on the VM in `/opt/ratel/.env`.

All data of this install is on the VM's disk. To upgrade, rerun the installer on the VM ([On a server](#on-a-server)), not a stack update: the `Version` parameter is read at the first boot only, and an update that changes the VM's image replaces the VM. The replaced VM is then kept, with its disk, so you can copy the data off it; delete it by hand afterwards. For an install whose data outlives its servers, use [Ratel for production on AWS](aws-production.md): ECS, RDS and ClickHouse, with Kafka if you want it.

The password is in the user data of the VM (AWS) or in its custom data (Azure), base64-encoded. Anyone who can read the VM's configuration in your account can read it. Use `deploy.sh` when that matters: it gives the VM only the hash.

## On your machine

The manual steps:

```sh
git clone https://github.com/ratel-ai/ratel.git
cd ratel
docker compose up -d --wait
```

This pulls `ratelai/ratel` at `RATEL_VERSION`: the value in `.env`, else the default in `docker-compose.yml`, which each release sets. Open `http://localhost:3000`.

With no configuration, the console, ingest and the MCP server work, and the readings that need a model report themselves skipped. Some parts need settings in `.env`:

| To use | Set |
|---|---|
| Model-backed readings (names, fix drafts, the analyst) | A model key, such as `ANTHROPIC_API_KEY` (see [`.env.example`](../../.env.example)) |
| Slack alerts | `RATEL_SECRET_KEY` |
| The Slack app, GitHub repositories | `RATEL_SECRET_KEY` and an `https` address. See [GitHub and Slack](../console.md#github-and-slack). |
| The proactive agent, sandboxes and the other experimental features | A switch. See [Features and flags](../console.md#features-and-flags). |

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

## Sign in

The console asks for an email and a password ([ADR 0027](../adr/0027-open-source-login.md)). The first admin is made in one of two ways:

- **The installer** puts `RATEL_ADMIN_EMAIL` (default `admin@localhost`) and a new `RATEL_ADMIN_PASSWORD` in `.env`, and prints the password once at the end. The first start makes the admin from them. Set `RATEL_ADMIN_EMAIL` in your shell before you run it to choose the email.
- **The setup page**, when those two settings are empty (`docker compose up` without a `.env`, the image alone, an upgrade from a release without a login): the first start prints a one-time link to the log. Find it with `docker compose logs web | grep setup`, open it, and choose the admin's name, email and password. The token works once, for 24 hours; a restart prints a new one.

Both are used only while the install has no account. The SDKs, MCP clients and webhooks never sign in: `/v1`, `/v2`, `/api/v1`, `/api/v2`, `/api/mcp`, `/api/health`, `/api/integrations/slack/**`, `/api/cron/**`, `/api/internal/**` and `/share/**` check their own credential (a project API key, a signature or a secret). Every other page, route and console action needs a signed-in account, and **Sign out** is in the account menu. An upgrade keeps all data and API keys.

### Open the demo without a password

With `--demo` on a private install, the installer prints a demo link first in its summary (`Demo: open http://localhost:3000/demo?token=…`). Open it and click **Open the demo**: the browser goes to Site Copilot and the tour starts, with no email and no password. The link signs the browser in as the *demo visitor*, a member with no password, for 24 hours. It works once, for 15 minutes. For a new link, on another browser or later, run in the install directory (with `sudo` when Docker needs it):

```bash
cd ~/ratel && sh scripts/demo-link.sh
```

The link opens only demo data. It works only while all of these are true, and the console checks them on each request:

- `RATEL_DEMO_LAUNCH=1` is in `.env`. The installer sets it for a private install with `--demo`, and removes it for `--access public`. A standard install, Cloud and a public install never set it.
- The install has an admin. Before one exists, the setup page comes first.
- Every project is a demo. As soon as a project that is not a demo exists (your own agent sends its first traces, or you make a project), the demo visitor's sessions end and new links are refused. Sign in as the admin from then on.

On the sample project, the demo visitor can do what a member can: change things, make API keys, run evaluations and the playground, and ask the project agent, which uses the model in `.env` and its costs. It cannot create a project: sign in as the admin for your own. The demo visitor appears on **Organization › Members**. It cannot be made an admin. Remove it to end its sessions at once, or set `RATEL_DEMO_LAUNCH=0` and restart to turn the links off. The token of a link is made in Postgres and only its hash is kept. A release before demo links prints the admin's password as before.

To add people, an admin opens **Organization › Members** and makes an invite link, for a member or an admin. No email is sent: copy the link and send it yourself. It works once, within 7 days; the new person chooses their name, email and password. With `--access public`, the link opens only after the proxy's login (user `ratel`), as every console page does: send that user and password with the link, on a private channel. On the same page an admin changes a person's role or removes them. The last admin always stays. A project API key is never an admin over MCP.

**A lost password.** No email is sent, so the console has no "forgot password" link. The operator gives the account a new password from the install directory (with `sudo` when Docker needs it):

```sh
cd ~/ratel && sh scripts/reset-password.sh ada@example.com
```

It prints a new password once, stores only its hash, and ends that account's sessions. It works for any account, an admin too, and needs only the running `web` and `db` containers.

To sign in with your identity provider (Google, Okta, Microsoft Entra ID, Keycloak, Authentik, or any OpenID Connect issuer), register the console as a web app client at the provider, with the redirect URL `<APP_PUBLIC_URL or BASE_URL>/login/oidc/callback`. Then set these in `.env` and restart:

| Setting | What it is |
| --- | --- |
| `RATEL_OIDC_ISSUER` | The provider's issuer URL, for example `https://accounts.google.com`. |
| `RATEL_OIDC_CLIENT_ID`, `RATEL_OIDC_CLIENT_SECRET` | The client you registered. |
| `RATEL_OIDC_ALLOWED_DOMAINS` | Email domains that may sign in, comma-separated (`acme.com`). |
| `RATEL_OIDC_ALLOWED_EMAILS` | Single addresses that may sign in, comma-separated. |
| `RATEL_OIDC_NAME` | The name on the button (optional). |

The sign-in page then shows **Sign in with …**. Set at least one allowed list; without one, the console does not start. A person with an allowed, provider-verified email signs in to the account with that email, or joins as a member when there is none. Make the first admin as above; an admin then promotes others on **Organization › Members**. Email and password sign-in stays on. A removed person whose domain is allowed can sign in again as a new member: take them out of the provider, or use `RATEL_OIDC_ALLOWED_EMAILS`. GitHub is not an OpenID Connect provider: use it through a broker such as Dex.

## Models

Model keys are optional. With no key, Ratel makes no outbound model call. The readings that need a model report themselves skipped, workflows keep their tool-order names, and topics are named from their own asks.

You choose who serves the models, in the environment. `MODEL_PROVIDER` names the vendor of the text models: Claude (the default), OpenAI, Google Cloud, Amazon Bedrock, a gateway (OpenRouter or Vercel AI Gateway), or a server you run (Ollama, llama.cpp, LiteLLM, or any chat completions server). `DECISION_PROVIDER` names the vendor of the decision model, and `EMBEDDING_BASE_URL` the embeddings server. A named vendor is used or nothing is, and a key goes only to its own vendor. The settings are in [`.env.example`](../../.env.example), and the vendors and their models in the [model kit's README](../../web/src/lib/readings/models/README.md). Organization settings > Models shows what is set up and why a model is off. The [proactive agent](../console.md#proactive-agent) is the exception: it runs on Claude only, through `ANTHROPIC_API_KEY` or Amazon Bedrock.

## First steps

1. In the console, the onboarding creates your first project and its key. The key is shown once. For another key later, open **Settings > API keys**. With no browser (a CI job, a script), choose the key yourself instead: put `RATEL_BOOTSTRAP_API_KEY=rtl_<32 or more letters, digits, - or _>` in `.env` (for example `printf 'rtl_%s\n' "$(openssl rand -hex 24)"`) and start or restart. The start stores its hash in your oldest project, or in a new **Default** project when there is none, and logs the project, never the key. Later starts find it and change nothing, and a key you revoke stays revoked.
2. Send a first trace. The same page has a snippet for each way in: **Existing OTel exporter**, **TypeScript**, **Python** and **curl**, each with your endpoint. Set `RATEL_API_KEY` to the key. On a new project's **Overview**, until the first data arrives, **Send a test trace** checks the key, `BASE_URL` and your proxy from the server. [Sending data](sending-data.md) covers the endpoints, the limits, the OpenTelemetry Collector and which attributes fill which pages.
3. To let an agent query Ratel, connect it over MCP: `POST <BASE_URL>/api/mcp` with `Authorization: Bearer <project key>`. The console's **Integrations** page has copy-paste setup for Claude Code, Claude Desktop, Cursor and VS Code, for example `claude mcp add --transport http ratel <BASE_URL>/api/mcp --header "Authorization: Bearer $RATEL_API_KEY"`. Details are in [web/src/lib/mcp/README.md](../../web/src/lib/mcp/README.md).

## Integrations

[Integrations on a self-hosted install](integrations.md) tells what each integration needs and what works on `localhost`:

- **MCP clients** (Claude Code, Claude Desktop, Cursor, VS Code): the organization's **Integrations** page has their setup. They use a project API key, as in [First steps](#first-steps).
- **Slack alerts** with an incoming webhook: `RATEL_SECRET_KEY`. The **Slack app**, with channels and buttons, also needs an https `APP_PUBLIC_URL`.
- **GitHub repositories**: [their own guide](../github-repositories.md).
- **Sandboxes** and the optional **Ratel Cloud services**: a VM service or a `RATEL_CLOUD_API_KEY`. The install calls Ratel Cloud, never the other way.

## Data retention

A new install deletes spans and logs older than 90 days, so its disk does not fill up. An install upgraded with data in it, from a release that had no default, deletes nothing until you choose: **Organization settings** says which, and `DATA_RETENTION_ENABLED=1` (delete) or `0` (keep everything) decides. `OTEL_SPAN_RETENTION_DAYS` and `OTEL_LOG_RETENTION_DAYS` set the days ([settings](../settings.md#background-jobs-and-data-retention)).

## Explore with demo data (optional)

```sh
docker compose --profile demo run --rm demo
```

A fresh install has no project: the console opens the onboarding, where you set up your own agent. This command seeds the sample project, Site Copilot: 30 days of agent activity, marked as sample data. Some pages fill in over the next couple of minutes. Run it again for a fresh copy, or to restore it after a delete. Its copy also has what the project agent would have found by now, with no model call: three cards in Needs you (Accept on the alert card creates a real alert), an answered chat on the Agent page and the agent's Memory. The guided tour (**Take the tour** on the Overview) ends on the agent and puts a question about the demo in its box. The agent answers only with a model: set `ANTHROPIC_API_KEY` (or `ANTHROPIC_BACKEND=bedrock`) in `.env`; without one it says what to set.

## On a server

> **Keep the console behind TLS.** It has its own login ([Sign in](#sign-in)), and it binds to `127.0.0.1` only: put your own proxy with TLS in front of it.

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
RATEL_ADMIN_EMAIL=you@example.com
RATEL_ADMIN_PASSWORD=<generated, 12 characters or more>
POSTGRES_PASSWORD=<generated>
TRACE_SIGNALS_HASH_SALT=<generated>
RATEL_SECRET_KEY=<generated>
CRON_SECRET=<generated>
SANDBOX_SECRETS_KEY=<generated with openssl rand -base64 32>
```

With `RATEL_INSECURE_DEFAULTS=0` in `.env` (the installer and `.env.example` set it), the app refuses to start while `POSTGRES_PASSWORD` or `TRACE_SIGNALS_HASH_SALT` is a public default, and the log names each one. `RATEL_INSECURE_DEFAULTS=1` starts anyway, with a banner in the log: use it only on your own machine. When `.env` does not set it, `docker compose up` sets it to 1: that is the case with no `.env`, and with a `.env` written before this release, so add `RATEL_INSECURE_DEFAULTS=0` to an older one.

Then start it with `docker compose up -d --wait`, and sign in as `RATEL_ADMIN_EMAIL`. Point your proxy at `127.0.0.1:3000`, and configure it so that:

- It passes every route: the console's login guards the console, and the SDK, MCP and webhook routes check their own credential ([Sign in](#sign-in)). If your proxy adds a login of its own, as the installer's `--access public` does, let `/v1`, `/v2`, `/api/v1`, `/api/v2`, `/api/mcp`, `/api/health` and Slack's two signed callbacks (`/api/integrations/slack/events` and `/api/integrations/slack/interactions`) pass without it.
- Everything else requires your login. That includes `/api/cron/drain`, which only matters if you set `RATEL_CRON=external`; it takes `CRON_SECRET` as a bearer, so give your scheduler that route and nothing else.
- It preserves `Host` or sets `X-Forwarded-Host`, otherwise console actions fail.

Model keys are optional, and so is the vendor of each kind of model (`MODEL_PROVIDER`, `DECISION_PROVIDER`, `EMBEDDING_BASE_URL`). Every field is explained in `.env.example`.

**TLS.** Terminate it at the proxy and keep `BASE_URL` on the `https://` address, since the console's snippets are built from it.

**Backups.** The state is in two volumes: Postgres (`ratel_pgdata`) and ClickHouse (`ratel_chdata`, the trace data). Dump it with `docker compose exec -T db pg_dump -U ratel ratel > ratel.sql`, and restore into an empty database with `docker compose exec -T db psql -U ratel ratel < ratel.sql`. Keep `.env` too: a lost `TRACE_SIGNALS_HASH_SALT` splits old hashes from new, and a lost `RATEL_SECRET_KEY` cannot open the stored Slack secrets.

**Upgrades.** Rerun the installer. By hand: check out the release's tag, set `RATEL_VERSION` in `.env` to the same version and run `docker compose up -d --wait`. The volume stays, also when the running version was built from source: its old `ratel-web` and `ratel-worker` images can then be deleted. Migrations run on boot. They add to the schema, except the migration that drops the Postgres trace tables (see [Upgrade to ClickHouse as the only store](#upgrade-to-clickhouse-as-the-only-store)). A rollback means restoring the dump you took before the upgrade and running the earlier version.

**Supported versions.** Fixes, security fixes included, ship as a patch of the newest minor release (`X.Y`). An older minor gets no patch: upgrade to the newest release to get the fix. Each release is installed and used by a smoke test before its image is tagged ([RELEASING.md](../../RELEASING.md#smoke-test)). [SECURITY.md](../../SECURITY.md) tells how to report a vulnerability.

**What the install sends.** Nothing to Ratel: no usage ping, no install count and no error reports. It calls an outside service only when you set one up: your model providers with their keys, Slack, the [Ratel Cloud services](integrations.md#ratel-cloud-services) with `RATEL_CLOUD_API_KEY`, and `RATEL_SELF_TELEMETRY_*` when you set both its key and its endpoint.

## Everyday commands

```sh
docker compose up -d --wait            # start, or move to a new RATEL_VERSION; migrations run on boot
docker compose down                    # stop, keeping your data
docker compose logs -f web worker      # follow the logs
docker compose down --volumes          # stop and DELETE ALL DATA
```

Two containers run the app from the same image: `web` serves the console and the API and only queues background work, and `worker` runs it (analysis, sweeps, model calls), so a slow job never holds up a request. To run everything in one container instead, start the image without `APP_ROLE`.

`POSTGRES_PASSWORD` is read only when the database is first created. Changing it later means deleting the data with the last command.

ClickHouse, the store of the trace data ([ADR-0025](../adr/0025-telemetry-in-clickhouse.md)), is required: the app does not start without `CLICKHOUSE_URL`. `docker-compose.yml` starts it next to Postgres, and `web` migrates it at boot. It sets `CLICKHOUSE_URL`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, `CLICKHOUSE_DATABASE`, `CLICKHOUSE_RQL_PASSWORD` for `web` and `worker`; `CLICKHOUSE_VERSION`, `CLICKHOUSE_PASSWORD`, `CLICKHOUSE_RQL_PASSWORD` and `RATEL_CLICKHOUSE_PORT` (8123) come from `.env`, and the installer makes both passwords. ClickHouse is the only store of the trace data (spans, logs, trace summaries, scores, trace events and their hits): the app writes and reads them there, and RQL runs there as its own user, with `CLICKHOUSE_RQL_PASSWORD`. Like `POSTGRES_PASSWORD`, `CLICKHOUSE_PASSWORD` is read only when its volume is first created.

### Upgrade to ClickHouse as the only store

This release needs ClickHouse, and it no longer reads or writes the six Postgres tables of trace
data (`otel_spans`, `otel_logs`, `otel_trace_summaries`, `trace_scores`, `trace_events`,
`trace_event_hits`). **Its migration drops the six tables**, with `telemetry_backfills`, the
schema `rql` and the role `ratel_rql`. The release before it removed the Postgres side and kept
the tables. Neither has a backfill or a copy back. An install that stored trace data in
Postgres moves it to ClickHouse first, on the last release that has the backfill (the MCP
operation `backfill_project_telemetry`):

1. Upgrade to that release and add ClickHouse: set `CLICKHOUSE_PASSWORD` and
   `CLICKHOUSE_RQL_PASSWORD` in `.env`, and run `docker compose up -d --wait`. The app writes both
   stores. An install that used `docker-compose.clickhouse.yml` keeps its data: the service and
   its volume have the same names. Remove `-f docker-compose.clickhouse.yml` (and the file from
   `COMPOSE_FILE`) from your commands.
2. Run `backfill_project_telemetry` for each project with history.
3. Wait until the backfill is complete for every table. `get_clickhouse_sync_status` shows each
   backfill done, no failed write, and no reconcile difference. Check the row counts of
   `trace_events` and `trace_event_hits` too, not only the spans: for each project, ClickHouse
   must hold as many as Postgres.
4. Turn on ClickHouse as the only store: set `CLICKHOUSE_ONLY=1` (`telemetry.clickhouse.only`)
   and run `docker compose up -d --wait`.
5. Run like this for a day. Check that the console shows new traces, and that
   `get_clickhouse_sync_status` shows no failed write.
6. Dump Postgres (see **Backups**). It is your only copy of the six tables after step 8.

> **Warning:** to go back to Postgres, run the copy back (`copy_back_project_telemetry`) and remove
> `CLICKHOUSE_ONLY` **before** you upgrade. After the upgrade, the copy back no longer exists.

7. Upgrade to the release before this one. The Postgres trace tables stay, but nothing reads or
   writes them. Check that it runs cleanly; there is no fixed wait.
8. Dump Postgres again, then upgrade to this release. Its migration drops the Postgres trace
   tables; it cannot be undone.
