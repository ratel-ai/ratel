<div align="center">
  <h1>Ratel</h1>
  <p>See what your AI agent gets wrong, and what to change. On your own infrastructure.</p>

  <p>
    <a href="https://www.ratel.sh/docs">Docs</a> •
    <a href="https://github.com/ratel-ai/skills">Skills</a> •
    <a href="https://discord.gg/75vAPdjYqT">Discord</a>
  </p>

  <p>
    <a href="https://github.com/ratel-ai/ratel/stargazers"><img src="https://img.shields.io/github/stars/ratel-ai/ratel?style=social" alt="GitHub stars" /></a>
    <a href="https://discord.gg/75vAPdjYqT"><img src="https://img.shields.io/discord/1478702964003705015?label=Discord&logo=discord&logoColor=white&color=5865F2" alt="Discord" /></a>
    <a href="https://github.com/ratel-ai/ratel/actions/workflows/nightly.yml"><img src="https://github.com/ratel-ai/ratel/actions/workflows/nightly.yml/badge.svg?branch=main" alt="Nightly tests" /></a>
    <a href="#license"><img src="https://img.shields.io/badge/license-Apache--2.0%20%26%20MIT-blue" alt="license" /></a>
  </p>
</div>

<div align="center">
  <img src="./docs/assets/ratel-flow-demo.gif" width="960" alt="Ratel flow animation" />
</div>

## Introduction

Ratel is a self-hosted platform for AI agents. Your agent sends it traces and its catalog of tools and skills. Ratel reads that traffic and shows you what the agent gets wrong, what people ask it for, and which changes would make it find and finish more.

It is for anyone building or running an agent who wants to see how it behaves and keep that data on their own machines. It runs as one application and one Postgres database, and it needs nothing else:

- **Console:** the pages you read and act on. See [What is in the console](#what-is-in-the-console).
- **Ingest and catalog APIs:** OTLP traces and logs, SDK events, catalog pull, skills and intent graph sync, authenticated with per-project API keys.
- **Background jobs:** a durable queue in Postgres, drained every minute. The `worker` container runs the jobs, from the same image as the console (one container does both when `APP_ROLE` is unset). There is no separate scheduler to run.
- **Readings:** what Ratel works out from the traffic, as jobs over a ledger of your agent's turns: Agent health signals, workflows and self-corrections, topics, intent clusters and the intent graph, the tool explorer, and match quality.

Model keys are optional. With no key, Ratel makes no outbound model call. The readings that need a model report themselves skipped, workflows keep their tool-order names, and topics are named from their own asks.

You choose who serves the models, in the environment. `MODEL_PROVIDER` names the vendor of the text models: Claude (the default), OpenAI, Google Cloud, Amazon Bedrock, a gateway (OpenRouter or Vercel AI Gateway), or a server you run (Ollama, llama.cpp, LiteLLM, or any chat completions server). `DECISION_PROVIDER` names the vendor of the decision model, and `EMBEDDING_BASE_URL` the embeddings server. A named vendor is used or nothing is, and a key goes only to its own vendor. The settings are in [`.env.example`](.env.example), and the vendors and their models in the [model kit's README](web/src/lib/readings/models/README.md). Organization settings > Models shows what is set up and why a model is off. The [proactive agent](#proactive-agent) is the exception: it runs on Claude only, through `ANTHROPIC_API_KEY` or Amazon Bedrock.

## Quick Start

**You need** Docker with Compose 2.24 or later, network access to pull images, about 5 GB of free disk in the Docker VM (the app and Postgres images take under 1 GB, the optional demo image 1.2 GB more, plus your data) and 4 GB of RAM for Docker (8 GB is comfortable). There is no build on your machine.

### One command

```sh
curl -fsSL https://raw.githubusercontent.com/ratel-ai/ratel/main/install.sh | sh
```

The installer works on macOS and Linux, on your machine or on a cloud VM. It checks Docker, Compose, RAM and disk, clones the repo at the latest release into `~/ratel` (`/opt/ratel` as root), creates `.env` with random secrets, pulls the published image of that release, starts the stack and waits for `/api/health`. On a Linux server with no Docker it offers to install Docker with Docker's `get.docker.com` script. On a cloud VM it prints the `ssh -L` tunnel command to reach the console. Run it again to upgrade: it pulls the image of the latest release and restarts. This also upgrades an install that was built from source. It keeps the data volume and the values in your `.env` (it sets `RATEL_VERSION` and `COMPOSE_FILE`), and it stops if the checkout has local changes or is newer than the release.

Options, after `sh -s --`: `--version <X.Y.Z>` (default: the latest release; `edge` is the last build of `main`), `--ref <branch|sha>` (build that from source instead, about 5 minutes), `--dir <path>`, `--yes` (ask nothing) and `--demo` (load the demo data). For example:

```sh
curl -fsSL https://raw.githubusercontent.com/ratel-ai/ratel/main/install.sh | sh -s -- --yes --demo
```

On a server with a public IP, `--access public` puts [Caddy](https://caddyserver.com) in front of the console, on ports 80 and 443, with a Let's Encrypt certificate and a login of its own (basic auth, user `ratel`), in front of the console's [sign-in](#sign-in). The password is new and printed once. `--domain <name>` sets the site name (default `<public-ip>.sslip.io`), `--tls internal` uses Caddy's own CA in place of Let's Encrypt, and `--auth-hash <bcrypt>` sets the password's hash. The routes that SDKs and MCP clients call with project API keys (`/v1`, `/v2`, `/api/v1`, `/api/v2`, `/api/mcp`), Slack's two signed callbacks (`/api/integrations/slack/events` and `/api/integrations/slack/interactions`) and `/api/health` pass without the login. A rerun keeps the mode, and `--access private` turns Caddy off. The installer writes `Caddyfile` and adds `docker-compose.caddy.yml` to `COMPOSE_FILE` in `.env`, so every `docker compose` command in the directory includes Caddy. The containers restart after a reboot.

### Deploy to your cloud

From your laptop, one command creates a VM in your cloud and installs Ratel on it:

```sh
curl -fsSL https://raw.githubusercontent.com/ratel-ai/ratel/main/deploy.sh | sh
```

`deploy.sh` finds the cloud you are logged in to: AWS (`aws sts get-caller-identity`), Google Cloud (the account and project of `gcloud`), Azure (`az account show`), DigitalOcean (`DIGITALOCEAN_TOKEN` or `doctl`) or Hetzner (`HCLOUD_TOKEN` or `hcloud`). With several, it asks, or takes `--cloud`. It uses [OpenTofu](https://opentofu.org) (`tofu`), or Terraform when OpenTofu is not installed. It creates one Ubuntu 24.04 LTS VM with 2 vCPU or more, 8 GB of RAM and 30 GB of disk or more, a firewall, a static IP and a dedicated SSH key. It shows the plan and a rough monthly cost per size, and asks before it creates anything. Then it follows the install and prints how to open the console. The modules are in [deploy/terraform/](deploy/terraform/).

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

### One-click deploy

Each button opens your cloud's console with Ratel's template, in your account. Nothing is created until you confirm there. The VM runs `install.sh`, as `deploy.sh` does, in the public mode (Caddy with TLS and a login for user `ratel`, with the password that you type) or in the private mode (no web port, an SSH tunnel). The template's version parameter (default `latest`) sets the release; its ref parameter builds a branch or commit from source instead.

| Cloud | Button | What it opens |
|---|---|---|
| AWS | [![Launch Stack](https://s3.amazonaws.com/cloudformation-examples/cloudformation-launch-stack.png)](https://console.aws.amazon.com/cloudformation/home#/stacks/quickcreate?templateURL=https%3A%2F%2Fratel-public-templates.s3.amazonaws.com%2Fcloudformation%2Fratel.yaml&stackName=ratel) | CloudFormation quick-create, with [deploy/cloudformation/ratel.yaml](deploy/cloudformation/ratel.yaml) (default VPC, `t3.large`, Elastic IP) |
| Azure | [![Deploy to Azure](https://aka.ms/deploytoazurebutton)](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2Fratel-ai%2Fratel%2Fmain%2Fdeploy%2Fazure%2Fazuredeploy.json) | A custom deployment, with [deploy/azure/azuredeploy.json](deploy/azure/azuredeploy.json) (its own network, `Standard_B2ms`, static IP) |
| Google Cloud | [![Open in Cloud Shell](https://gstatic.com/cloudssh/images/open-btn.svg)](https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=https%3A%2F%2Fgithub.com%2Fratel-ai%2Fratel&cloudshell_git_branch=main&cloudshell_tutorial=deploy%2Fcloudshell%2Ftutorial.md&show=terminal) | Cloud Shell, with a [tutorial](deploy/cloudshell/tutorial.md) that runs `./deploy.sh up --cloud gcp` |

The password is in the user data of the VM (AWS) or in its custom data (Azure), base64-encoded. Anyone who can read the VM's configuration in your account can read it. Use `deploy.sh` when that matters: it gives the VM only the hash.

### On your machine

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
| Model-backed readings (names, fix drafts, the analyst) | A model key, such as `ANTHROPIC_API_KEY` (see [`.env.example`](.env.example)) |
| Slack alerts | `RATEL_SECRET_KEY` |
| The Slack app, GitHub repositories | `RATEL_SECRET_KEY` and an `https` address. See [GitHub and Slack](#github-and-slack). |
| The proactive agent, sandboxes and the other experimental features | A switch. See [Experimental features](#features-and-flags). |

A variable exported in your shell wins over `.env` for the values that `docker-compose.yml` reads: `RATEL_VERSION`, `RATEL_PORT`, `RATEL_DB_PORT`, `POSTGRES_PASSWORD`, `RATEL_ORG_NAME` and `TRACE_SIGNALS_HASH_SALT`. Check with `docker compose config` when the version or a port is not the one you expect.

To run your own changes, build from the checkout with the override file:

```sh
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build --wait
```

Or put `COMPOSE_FILE=docker-compose.yml:docker-compose.build.yml` in `.env`, and each `docker compose` command uses it.

If port 3000 or 5432 is taken, set `RATEL_PORT` and `RATEL_DB_PORT` in `.env` (copy `.env.example`) and set `BASE_URL` to the address you open, such as `http://localhost:3950`. The console's snippets and the demo's links use `BASE_URL`.

If `docker compose up --wait` fails, read `docker compose logs db web worker`. A full Docker disk shows up only in the `db` log (`No space left on device`). On a small machine the worker can report unhealthy for the first minutes after a restart, while it catches up on queued jobs; it usually settles by itself.

### The image alone

Each release publishes the image `docker.io/ratelai/ratel` for linux/amd64 and linux/arm64, tagged with its version (such as `0.14.0`), its minor (`0.14`) and `latest`. `edge` follows `main`. The image needs a Postgres 16 database:

```sh
docker run -d -p 127.0.0.1:3000:3000 \
  -e DATABASE_URL=postgres://ratel:ratel@<db-host>:5432/ratel -e DATABASE_SSL=disable \
  -e DATABASE_MIGRATE_ON_BOOT=1 ratelai/ratel:0.14
```

Without `APP_ROLE`, the one container serves the console and runs the jobs. `GET /api/health` answers `200` when it is ready. [RELEASING.md](RELEASING.md) tells how releases and images are made.

### Sign in

The console asks for an email and a password ([ADR 0027](docs/adr/0027-open-source-login.md)). The first admin is made in one of two ways:

- **The installer** puts `RATEL_ADMIN_EMAIL` (default `admin@localhost`) and a new `RATEL_ADMIN_PASSWORD` in `.env`, and prints the password once at the end. The first start makes the admin from them. Set `RATEL_ADMIN_EMAIL` in your shell before you run it to choose the email.
- **The setup page**, when those two settings are empty (`docker compose up` without a `.env`, the image alone, an upgrade from a release without a login): the first start prints a one-time link to the log. Find it with `docker compose logs web | grep setup`, open it, and choose the admin's name, email and password. The token works once, for 24 hours; a restart prints a new one.

Both are used only while the install has no account. The SDKs, MCP clients and webhooks never sign in: `/v1`, `/v2`, `/api/v1`, `/api/v2`, `/api/mcp`, `/api/health`, `/api/integrations/slack/**`, `/api/cron/**`, `/api/internal/**` and `/share/**` check their own credential (a project API key, a signature or a secret). Every other page, route and console action needs a signed-in account, and **Sign out** is in the account menu. An upgrade keeps all data and API keys.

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

### First steps

1. In the console, open **Settings > API keys** and create a key. It is shown once. With no browser (a CI job, a script), choose the key yourself instead: put `RATEL_BOOTSTRAP_API_KEY=rtl_<32 or more letters, digits, - or _>` in `.env` (for example `printf 'rtl_%s\n' "$(openssl rand -hex 24)"`) and start or restart. The start stores its hash in your oldest project, or in a new **Default** project when there is none, and logs the project, never the key. Later starts find it and change nothing, and a key you revoke stays revoked.
2. Send a first trace. The same page has a snippet for each way in: **Existing OTel exporter**, **TypeScript**, **Python** and **curl**, each with your endpoint. Set `RATEL_API_KEY` to the key. On a new project's **Overview**, until the first data arrives, **Send a test trace** checks the key, `BASE_URL` and your proxy from the server. [Sending data](docs/self-hosting/sending-data.md) covers the endpoints, the limits, the OpenTelemetry Collector and which attributes fill which pages.
3. To let an agent query Ratel, connect it over MCP: `POST <BASE_URL>/api/mcp` with `Authorization: Bearer <project key>`. The console's **Integrations** page has copy-paste setup for Claude Code, Claude Desktop, Cursor and VS Code, for example `claude mcp add --transport http ratel <BASE_URL>/api/mcp --header "Authorization: Bearer $RATEL_API_KEY"`. Details are in [web/src/lib/mcp/README.md](web/src/lib/mcp/README.md).

### Integrations

[Integrations on a self-hosted install](docs/self-hosting/integrations.md) tells what each integration needs and what works on `localhost`:

- **MCP clients** (Claude Code, Claude Desktop, Cursor, VS Code): the organization's **Integrations** page has their setup. They use a project API key, as in [First steps](#first-steps).
- **Slack alerts** with an incoming webhook: `RATEL_SECRET_KEY`. The **Slack app**, with channels and buttons, also needs an https `APP_PUBLIC_URL`.
- **GitHub repositories**: [their own guide](docs/github-repositories.md).
- **Sandboxes** and the optional **Ratel Cloud services**: a VM service or a `RATEL_CLOUD_API_KEY`. The install calls Ratel Cloud, never the other way.

### Data retention

A new install deletes spans and logs older than 90 days, so its disk does not fill up. An install upgraded with data in it, from a release that had no default, deletes nothing until you choose: **Organization settings** says which, and `DATA_RETENTION_ENABLED=1` (delete) or `0` (keep everything) decides. `OTEL_SPAN_RETENTION_DAYS` and `OTEL_LOG_RETENTION_DAYS` set the days ([settings](docs/settings.md#background-jobs-and-data-retention)).

### Features and flags

Tasks, Ship, session replay and the improvement-loop MCP tools are on for every install. Each feature behind a flag has an `FF_*` variable: `1` (or `true`) turns it on, `0` (or `false`) turns it off, and unset keeps the default below. Set it in `.env` and run `docker compose up -d --wait`. The config file key is `flags.<key>` ([web/README.md](web/README.md#configuration)).

`RATEL_EXPERIMENTAL_FEATURES=1` turns on every feature marked **experimental** at once. It does not turn on the opt-in features, which need settings of their own, and a feature's own `FF_*` value always comes first.

| Feature | Variable | Default | What it needs |
| --- | --- | --- | --- |
| Sentiment analysis (`sentimentAnalysis`) | `FF_SENTIMENT_ANALYSIS` | on | Nothing. Its closed questions about people's words use the decision model (`DECISION_PROVIDER`, or `OPENAI_API_KEY`); without one, the reading is rules and the sentiment lexicon only |
| Hallucination detection (`hallucinationDetection`) | `FF_HALLUCINATION_DETECTION` | on | Nothing. One of its seven kinds needs Sentiment analysis's model answers |
| Tool-run insights (`toolRunInsights`) | `FF_TOOL_RUN_INSIGHTS` | on | Nothing |
| MCP Apps (`mcpApps`) | `FF_MCP_APPS` | on | An MCP host that shows interactive views |
| GitHub repositories (`githubRepositories`) | `FF_GITHUB_REPOSITORIES` | opt-in | A GitHub App: the `GITHUB_*` settings ([guide](docs/github-repositories.md)) |
| Agents (`agents`) | `FF_AGENTS` | opt-in | Claude: `ANTHROPIC_API_KEY`, or `ANTHROPIC_BACKEND=bedrock` |
| Sandboxes and evals (`evals`) | `FF_EVALS` | opt-in | A VM service: `RATEL_CLOUD_API_KEY` or `BOAT_API_KEY` ([guide](docs/self-hosting/integrations.md)) |
| Eval gate (`evalGate`) | `FF_EVAL_GATE` | experimental | A text model for replays and judged criteria (`ANTHROPIC_API_KEY` or `MODEL_PROVIDER`) |
| Catalog drift (`rankingCatalogDrift`) | `FF_RANKING_CATALOG_DRIFT` | experimental | Nothing |
| Agents and MCP servers pages (`agentsPages`) | `FF_AGENTS_PAGES` | experimental | Nothing |
| One failed-run rule (`unifiedRunStatus`) | `FF_UNIFIED_RUN_STATUS` | experimental | Nothing |
| Health on the shown window (`healthFixedWindow`) | `FF_HEALTH_FIXED_WINDOW` | experimental | Nothing |
| Prompts and models in the Catalog (`agentConfig`) | `FF_AGENT_CONFIG` | experimental | Nothing |
| PII Redaction (`piiRedaction`) | `FF_PII_REDACTION` | experimental | `TRACE_SIGNALS_HASH_SALT`, which keys the hashed tokens ([guide](docs/pii-redaction.md)) |
| Runs with no tool calls on Agent health (`toollessRunHealth`) | `FF_TOOLLESS_RUN_HEALTH` | experimental | Nothing |
| Onboarding flow (`onboardingFlow`) | `FF_ONBOARDING_FLOW` | experimental | Nothing |
| `ratel connect` (`agentConnect`) | `FF_AGENT_CONNECT` | experimental | Nothing |
| The Overview's agent without a chat (`overviewSetup`) | `FF_OVERVIEW_SETUP` | experimental | Agents (`FF_AGENTS`) |
| RQL on ClickHouse (`rqlClickhouse`) | `FF_RQL_CLICKHOUSE` | experimental | ClickHouse: `CLICKHOUSE_URL` and `CLICKHOUSE_RQL_PASSWORD`; off without them, whatever is set |
| RQL shadow runs on the other engine (`rqlClickhouseShadow`) | `FF_RQL_CLICKHOUSE_SHADOW` | experimental | The same as RQL on ClickHouse |

An opt-in feature that is off shows what to set on its page. [docs/settings.md](docs/settings.md#feature-flags-one-by-one) describes each flag.

The MCP server lists about 130 tools by default, and about 90 more with all the features on (the agent, sandboxes and evals, GitHub repositories, prompts and models). For the exact list, call `tools/list` on `<BASE_URL>/api/mcp` with a project key.

### Explore with demo data (optional)

```sh
docker compose --profile demo run --rm demo
```

A fresh install seeds this sample project, Site Copilot, by itself the first time the console opens with no project: 30 days of agent activity, marked as sample data, seeded once per organization (deleting it does not bring it back). Some pages fill in over the next couple of minutes. This command replaces it with a fresh copy, or restores it after a delete.

### On a server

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

**Backups.** All state is in the Postgres volume (`ratel_pgdata`). Dump it with `docker compose exec -T db pg_dump -U ratel ratel > ratel.sql`, and restore into an empty database with `docker compose exec -T db psql -U ratel ratel < ratel.sql`. Keep `.env` too: a lost `TRACE_SIGNALS_HASH_SALT` splits old hashes from new, and a lost `RATEL_SECRET_KEY` cannot open the stored Slack secrets.

**Upgrades.** Rerun the installer. By hand: check out the release's tag, set `RATEL_VERSION` in `.env` to the same version and run `docker compose up -d --wait`. The volume stays, also when the running version was built from source: its old `ratel-web` and `ratel-worker` images can then be deleted. Migrations run on boot and only add to the schema, so a rollback means restoring the dump you took before the upgrade and running the earlier version.

**Supported versions.** Fixes, security fixes included, ship as a patch of the newest minor release (`X.Y`). An older minor gets no patch: upgrade to the newest release to get the fix. Each release is installed and used by a smoke test before its image is tagged ([RELEASING.md](RELEASING.md#smoke-test)). [SECURITY.md](SECURITY.md) tells how to report a vulnerability.

**What the install sends.** Nothing to Ratel: no usage ping, no install count and no error reports. It calls an outside service only when you set one up: your model providers with their keys, Slack, the [Ratel Cloud services](docs/self-hosting/integrations.md#ratel-cloud-services) with `RATEL_CLOUD_API_KEY`, and `RATEL_SELF_TELEMETRY_*` when you set both its key and its endpoint.

### Everyday commands

```sh
docker compose up -d --wait            # start, or move to a new RATEL_VERSION; migrations run on boot
docker compose down                    # stop, keeping your data
docker compose logs -f web worker      # follow the logs
docker compose down --volumes          # stop and DELETE ALL DATA
```

Two containers run the app from the same image: `web` serves the console and the API and only queues background work, and `worker` runs it (analysis, sweeps, model calls), so a slow job never holds up a request. To run everything in one container instead, start the image without `APP_ROLE`.

`POSTGRES_PASSWORD` is read only when the database is first created. Changing it later means deleting the data with the last command.

ClickHouse, the coming store of telemetry ([ADR-0025](docs/adr/0025-telemetry-in-clickhouse.md)), is optional for now. `docker compose -f docker-compose.yml -f docker-compose.clickhouse.yml up -d --wait` starts it next to Postgres, and `web` migrates it at boot. It sets `CLICKHOUSE_URL`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD` and `CLICKHOUSE_DATABASE` for `web` and `worker`; `CLICKHOUSE_PASSWORD` and `RATEL_CLICKHOUSE_PORT` (8123) come from `.env`. Nothing reads or writes it yet.

## What is in the console

An organization holds projects, and each project is one agent's view. The project rail is grouped in stages:

| Stage | Page | What it shows |
|---|---|---|
| Monitor | **Overview** | The project at a glance: activity over the last 7 or 30 days, and what needs attention. |
| | **Dashboards** | Your own charts and widgets, and scorers. A dashboard exports and imports as JSON. |
| | **Explore** | Ad hoc queries and charts over the project's data. |
| | **Agent health** | What your agent gets wrong: the issues, and a report that prints. |
| | **Traces** | Every run step by step, with spans, operations and logs, a session replayed as a chat, and two traces side by side. |
| | **Alerts** | Rules on the project's figures, with destinations such as Slack. |
| Insights | **Tasks** | What people tried to do, down to each session, by tools or by steps. |
| | **Intents** | What people ask for. **All intents** lists the topics, **Flows** shows what people want next, ask after ask, and **Map** lays the intents out. |
| | **Self-corrections** | The times the agent retried, switched tools, gave up or apologized. |
| Improve | **Improvements** | **Fixes** is the one list of changes that would make your agent find and finish more. **Quality** measures how well searches find the right tool, with misses, description rewrites and experiments. **Adaptive ranking** puts the tool your agent needs first, using what people asked before. |
| Ship | **Ship** | What went live, and the fix each change came from. |
| Other | **Catalog** | Every **tool** and **skill** your agent can use, and how each one is found. **Test a search** ranks a prompt against the live catalog, with what-if edits. |
| | **MCP** | How to connect an MCP client to this project. |
| | **Settings** | General settings, **API keys**, **Notifications**, SDK events under **Developer**, and a danger zone. |

The organization has **Projects**, **Integrations** (MCP setup for Claude Code, Claude Desktop, Cursor and VS Code) and **Settings**, with **Models** (which vendor serves each kind of model), **Slack**, **Ratel Cloud** and a danger zone.

These pages appear only with their [experimental feature](#features-and-flags) on:

| Page | Where | Feature |
|---|---|---|
| **Agent** | Project rail | `FF_AGENTS` |
| **Evals**, **Datasets**, **Sandboxes** | Project rail | `FF_EVALS` |
| **Agents**, **MCP servers** | Under Traces | `FF_AGENTS_PAGES` |
| **Sentiment analysis** | Under Traces | `FF_SENTIMENT_ANALYSIS` |
| **Hallucinations** | Under Insights | `FF_HALLUCINATION_DETECTION` |
| **Prompts**, **Models** | Under Catalog | `FF_AGENT_CONFIG` |
| **Repositories** | Project settings | `FF_GITHUB_REPOSITORIES` |

## Proactive agent

Each project has a **Project Agent**, shared by its team, and each person has a **User Agent**. The agents work with the same tools as the MCP server, so they can do only what the MCP operations allow. The design is in [ADR-0016](docs/adr/0016-agents-on-the-operations.md), the code in [web/src/lib/agents/](web/src/lib/agents/README.md).

- **Chat.** Ask the Project Agent about the project on the **Agent** page, or from the Overview.
- **Cards.** The agent reports a finding or proposes a change as a card. A person accepts, rejects, acks, skips or defers it. Each card has a prompt to copy into Claude Code.
- **Routines.** A routine runs on a schedule or on events, and may make cards. Each project gets system routines: a trace sweep every 6 hours, a scorer watch, and a triage of fired alerts and bad trace windows. With GitHub repositories on, a code change watch also runs after a push to the default branch or a deployment.
- **Approvals.** The agent changes nothing by itself. A change waits for a person: the Accept of a card, or an approval in the thread.
- **Slack.** The cards of a project post to one Slack channel, with their buttons. A person links their Slack account once to press them. The User Agent answers direct messages to the Slack app.
- **MCP.** The agent's tools (threads, cards, approvals, memory, routines) are on the MCP server too.

To turn it on:

1. Set `FF_AGENTS=1` (or `RATEL_EXPERIMENTAL_FEATURES=1`) in `.env`.
2. Give it Claude: `ANTHROPIC_API_KEY`, or `ANTHROPIC_BACKEND=bedrock` with an AWS login. The other vendors of `MODEL_PROVIDER` do not run the agent. Without Claude, the agent answers "The agent has no model".
3. Keep the `worker` container running: each agent run is a background job.
4. Run `docker compose up -d --wait`.

The limits per run and per day (`AGENTS_RUN_BUDGET_USD`, `AGENTS_RUN_MAX_STEPS`, `AGENTS_CARD_DAILY_CAP`, `AGENTS_CARD_MIN_SEVERITY`) and the models (`AGENTS_CHEAP_MODEL`, `AGENTS_STRONG_MODEL`) are in [`web/.env.example`](web/.env.example). For Slack, set up the Slack app (see [GitHub and Slack](#github-and-slack)).

**On open source, the User Agent's MCP tools do not work.** They need a person's MCP sign-in (OAuth), and only the Cloud edition has it. A project API key is refused. Reach the User Agent through Slack instead.

## GitHub and Slack

Both need `RATEL_SECRET_KEY` (32 characters or more: `openssl rand -hex 32`), which seals the secrets that Ratel stores. Both also need an `https` address that GitHub or Slack can reach: set `BASE_URL` (or `APP_PUBLIC_URL`) to it. On a `localhost` install, Slack alerts can still post through an incoming webhook, and GitHub's webhooks can come through a forwarder.

- **GitHub repositories** (`FF_GITHUB_REPOSITORIES=1` or the experimental switch): link a project to its repositories, find the agents in the code, record the commit behind each trace and comment a before/after on pull requests. You create a GitHub App once, in one click. See [Connect your GitHub repositories](docs/github-repositories.md).
- **Slack**: alerts to a channel, and, with the agent on, cards with buttons and the User Agent in direct messages. A proxy must let Slack's two routes through without a login (see [On a server](#on-a-server)). See [Integrations on a self-hosted install](docs/self-hosting/integrations.md).

## Repo layout

```
web/                           # @ratel/platform: the console and APIs (code in web/src)
mcp-apps/                      # @ratel/mcp-apps: the MCP Apps views, built for web/'s MCP server
packages/
├── brand/                     # @ratel/brand: palette, fonts and logo assets
└── design-system/             # @ratel/design-system: semantic tokens and UI primitives
examples/                      # Agents in common frameworks that send traces to Ratel
deploy/                        # Terraform, CloudFormation, Azure and Cloud Shell templates; the OTel Collector config
scripts/                       # Repository checks, and the tests of install.sh and deploy.sh
docs/
├── adr/                       # Architecture decision records
├── self-hosting/              # Guides: sending data, integrations, the ingest queue, Kafka
├── schemas/                   # JSON Schemas of the platform's documents
├── perf/                      # How the console's speed is measured
└── assets/                    # Images and other static assets
ee/                            # Manifest of the Cloud edition; its source is private
install.sh, deploy.sh          # The installer, and the VM deploy to your cloud
docker-compose.yml             # db, web and worker (and demo, behind a profile)
docker-compose.*.yml           # Overlays: build from source, Caddy, the OTel Collector, Kafka
llms.txt                       # The entry point for AI tools that read about Ratel
```

The open-source edition needs nothing from `ee/`. The Cloud edition adds sign-in and accounts, billing, teams and MCP sign-in, from a private repository.

The self-hosting guides are listed in [docs/README.md](docs/README.md): [sending data](docs/self-hosting/sending-data.md), [integrations](docs/self-hosting/integrations.md), [GitHub repositories](docs/github-repositories.md), [the ingest queue](docs/self-hosting/ingest-queue.md) and [Kafka](docs/self-hosting/kafka.md).

The SDKs (the Rust core, the TypeScript and Python SDKs, adapters, rankers, telemetry and the catalog protocol) live in [ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk).

The application's own layout and commands are in [web/README.md](web/README.md), and the layers of its core in [web/src/lib/README.md](web/src/lib/README.md).

## Development

### Ratel Platform

Prerequisites: Node 24+ and pnpm 10.28+, with Docker for the platform's Postgres. 

- [web/README.md](web/README.md)

### Ratel SDK

The SDKs are developed in [ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk). The platform uses the published `@ratel-ai/sdk` and `@ratel-ai/telemetry` packages from npm.

## Contributing

- [CONTRIBUTING.md](CONTRIBUTING.md)
- [AGENTS.md](AGENTS.md): for coding agents working in this repo
- [SECURITY.md](SECURITY.md): how to report a vulnerability, and which versions get fixes

## License

The `ratel-ai-core` engine, now in [ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk), is licensed under [Apache-2.0](LICENSE-APACHE), an explicit patent grant for the engine others embed. Everything else (the platform application, SDKs, telemetry helpers, examples) is [MIT](LICENSE.md). See [ADR-0006](docs/adr/0006-licensing.md) for the rationale.
