# Integrations on a self-hosted install

This guide shows how to connect a self-hosted Ratel install to Slack, how to run sandboxes, and
what the optional Ratel Cloud services do. Each part says what works on a `localhost` install and
what needs a public address.

GitHub has its own guide: [GitHub repositories](../github-repositories.md).

| Integration | Settings | Works on `localhost` |
|---|---|---|
| [Slack alerts (incoming webhook)](#slack-alerts-with-an-incoming-webhook) | `RATEL_SECRET_KEY` | Yes |
| [Slack app (channels, buttons)](#the-slack-app) | `RATEL_SECRET_KEY`, `APP_PUBLIC_URL` (https) | No: Slack needs https |
| [Sandboxes](#sandboxes) | `SANDBOX_PROVIDER`, `BOAT_API_KEY` or `RATEL_CLOUD_API_KEY`, `SANDBOX_SECRETS_KEY`, `SANDBOX_CALLBACK_URL` | Only with `local-docker` (development) |
| [Ratel Cloud services](#ratel-cloud-services) | `RATEL_CLOUD_API_KEY`, `RATEL_CLOUD_URL` | Yes: the install calls Ratel Cloud, never the other way |

## Turn the features on

Slack alerts and the Slack app work with no switch. The rest is behind experimental switches,
off by default. Set them in the install's `.env`, then run `docker compose up -d --wait`:

| Feature | Switch |
|---|---|
| The agents: cards and their Slack buttons, the chat with the bot in Slack | `FF_AGENTS=1`, plus Claude: `ANTHROPIC_API_KEY`, or `ANTHROPIC_BACKEND=bedrock` |
| Sandboxes and Evals | `FF_EVALS=1` |

`RATEL_EXPERIMENTAL_FEATURES=1` turns them all on at once. With a switch off, its pages answer 404.
GitHub repositories have no switch: they work once the GitHub App's `GITHUB_*` settings are set
([Connect your GitHub repositories](../github-repositories.md)).

## Before you start: `RATEL_SECRET_KEY`

Ratel seals the secrets it must read back (a Slack webhook URL, the Slack app's client secret, a
GitHub App's private key) with `RATEL_SECRET_KEY`. Without it, Ratel stores none of them, and the
console says so where it needs one.

1. Make a key of at least 32 characters:

   ```sh
   openssl rand -hex 32
   ```

2. Set it as `RATEL_SECRET_KEY` in the install's `.env`, then restart the install.

> **Warning:** keep the key. Another key cannot open what this key sealed. If you change it, save
> each Slack webhook, the Slack app and the GitHub App again.

## Slack alerts with an incoming webhook

An alert can post to a Slack channel through a Slack incoming webhook. Ratel only sends: Slack
never calls the install. This works on `localhost`.

1. In Slack, create an incoming webhook for the channel
   ([Slack's guide](https://api.slack.com/messaging/webhooks)). Its URL starts with
   `https://hooks.slack.com/`.
2. In Ratel, open the project, then **Settings › Notifications**. Open **Other ways to connect ›
   Webhook URL**, paste the URL and click **Add destination**.
3. Pick the destination on each alert that must post there.

Ratel accepts only a `https://hooks.slack.com/` URL. It stores the URL sealed and shows only its
last characters.

## The Slack app

The Slack app lets an alert post to any channel you pick from a list, without one webhook per
channel. With the agents on (`FF_AGENTS=1`, see [Turn the features on](#turn-the-features-on)), it
also adds the buttons on Ratel's cards and the chat with the bot.

**Needs:** `RATEL_SECRET_KEY`, and an https address that Slack can reach. Slack refuses an `http`
redirect URL, so the Slack app does not work on a `localhost` install. Use an incoming webhook
there (above).

1. Set `APP_PUBLIC_URL` to the install's https address, for example `https://ratel.example.com`,
   and restart. (Without it, Ratel uses `BASE_URL`.)
2. Open **Organization settings › Slack**.
3. Click **Create the app in Slack**. Slack opens its create-app page with a manifest
   that holds the scopes and the URLs of this install. Pick your workspace and create the app.
4. In Slack, under **Basic Information › App Credentials**, copy the client ID, the client secret
   and (with the agents on) the signing secret. Paste them in Ratel and save. Ratel seals them.
5. Click **Add to Slack** and allow the app in your workspace.

A fired alert of the metric form also posts a chart of its metric under its text, in a channel of
the app (a webhook gets the text only). The chart needs the scopes `files:write` (the upload) and
`channels:join` (the app joins a public channel to share a file there; invite it to a private
one). For an app made before Ratel asked for them: add both scopes under **OAuth & Permissions** in
Slack, then in Ratel **Disconnect** Slack and click **Add to Slack** again. The alert channels stay.
Until then, the alerts arrive as text only.

For an app that exists already, **Organization settings › Slack** lists each setting and the URLs to
copy into it. Keep Socket Mode off: Ratel receives Slack's requests over https only.

The app's requests from Slack (buttons and messages to the bot) come to
`/api/integrations/slack/interactions` and `/api/integrations/slack/events`. A proxy in front of
the install must let them through without a login. Slack signs each request with the signing
secret, and Ratel refuses a request whose signature does not match. `install.sh --access public`
(and `deploy.sh`) open these two routes in Caddy. The other Slack routes (install, sign-in) are
pages that a person opens in the browser, so they keep the login.

**Limits on open source:**

- **No direct messages to people.** Ratel finds a person in Slack by their email. The open-source
  install has one local operator and no member emails, so a message to a person (for example "tell
  me when this build ends") is not sent. Post to a channel instead.
- `SLACK_URL` changes Slack's own address, for GovSlack. Leave it unset for Slack.

## Sandboxes

A sandbox runs a version of your agent in a VM, for evals and before/after checks. Sandboxes and
Evals are behind `FF_EVALS=1` (or `RATEL_EXPERIMENTAL_FEATURES=1`). With it off, their pages answer
404. Ratel needs a VM service for them. Choose one with `SANDBOX_PROVIDER`:

| `SANDBOX_PROVIDER` | Needs | Use |
|---|---|---|
| `boat` | `BOAT_API_KEY` (optional: `BOAT_API_URL`, `BOAT_VM_TYPE`, `BOAT_BUILD_VM_TYPE`) | Your own account on the VM service. Make the key with the `evals` preset: the `ci` preset lacks `network.write`, and each build fails. |
| `ratel` | `RATEL_CLOUD_API_KEY` | The VMs of Ratel Cloud (see [Ratel Cloud services](#ratel-cloud-services)). |
| `local-docker` | Docker on the same machine | Development and tests only. Ratel refuses it in production. |

When `SANDBOX_PROVIDER` is unset, Ratel uses `boat` when `BOAT_API_KEY` is set, else `ratel` when
`RATEL_CLOUD_API_KEY` is set. With neither, **Sandboxes** says that sandboxes are not configured.

Also set:

- `SANDBOX_SECRETS_KEY`: seals the secrets that you give to a sandbox (an API key that your agent
  needs). Make it with `openssl rand -base64 32` and put it in the install's `.env`. Without it,
  sandboxes cannot hold secrets.
- `SANDBOX_BUNDLE_DIR`: where Ratel keeps the pushed bundles. Unset, it uses a folder in the
  system's temporary folder, which a restart can empty. Set a persistent folder in production.

### `SANDBOX_CALLBACK_URL`

An agent that runs in a sandbox VM sends its traces and results back to Ratel. It gets
`RATEL_BASE_URL=<callback>/api/v1`, where `<callback>` is `SANDBOX_CALLBACK_URL`, else
`APP_PUBLIC_URL`.

- The VM runs somewhere else (`boat` or `ratel`), so that address must reach your install from the
  internet. A `localhost` address does not: the run starts, but its traces and results never come
  back.
- The VM calls only `/api/v1`, with a project API key, so a proxy that lets `/api/v1` through
  needs no other rule.
- Set `SANDBOX_CALLBACK_URL` when the VMs reach the install at another address than people do, for
  example a private network address, or a tunnel while you test on a laptop.
- With `local-docker`, each VM is a Docker container on the same machine, and `localhost` inside it
  is the container itself. Set `SANDBOX_CALLBACK_URL` to an address of the host that containers
  reach, for example `http://host.docker.internal:3000` on Docker Desktop.

Each sandbox limit (runs per day, run time, VM starts) has a `SANDBOX_*` setting with a safe
default. A value above the hard limit counts as the hard limit.

## Ratel Cloud services

A self-hosted install can use some services of Ratel Cloud over HTTPS with a Ratel Cloud API key:

| Service | What it does | Where you turn it on |
|---|---|---|
| VMs | Runs sandboxes on Ratel Cloud's VMs (`SANDBOX_PROVIDER=ratel`). | The setting above. |
| Sandbox builder | Builds a simulated sandbox from a linked repository. | Per project, with **Use Ratel Cloud for simulated sandboxes**. |
| Tool simulator | Answers a simulated tool call that no recording matches. | The same per-project setting. |

1. Create an API key in your Ratel Cloud organization.
2. Set it as `RATEL_CLOUD_API_KEY` and restart. Leave `RATEL_CLOUD_URL` unset unless you were given
   another address.
3. Open **Organization settings › Ratel Cloud** to see the connection, the services that are on and
   their quotas.

**What is sent, and when:**

- Without `RATEL_CLOUD_API_KEY`, the install sends no request to Ratel Cloud. The console still
  shows **Organization settings › Ratel Cloud** and the "Simulated sandboxes" option as part of
  Ratel Cloud, so you know they exist. They do nothing until you set a key.
- With the key, the builder and the simulator get data only for a project where an admin turned on
  **Use Ratel Cloud for simulated sandboxes**. The builder gets the repository without files that
  can hold secrets, and up to 20 redacted traces.
- Ratel Cloud never calls your install. The install starts each call and polls for the result, so
  these services also work on `localhost`. Only the sandbox VMs call back (see
  [`SANDBOX_CALLBACK_URL`](#sandbox_callback_url)).
- The VMs, builds and simulator calls count against the quotas of the key's Ratel Cloud
  organization.

## All the settings in this guide

| Setting | Part |
|---|---|
| `FF_AGENTS`, `FF_EVALS`, `RATEL_EXPERIMENTAL_FEATURES` | Turn the features on |
| `RATEL_SECRET_KEY` | Slack alerts, Slack app, GitHub App |
| `APP_PUBLIC_URL`, `BASE_URL` | Slack app, sandbox callback |
| `SLACK_URL` | Slack app (GovSlack only) |
| `SANDBOX_PROVIDER` | Sandboxes |
| `BOAT_API_KEY`, `BOAT_API_URL`, `BOAT_VM_TYPE`, `BOAT_BUILD_VM_TYPE` | Sandboxes (`boat`) |
| `SANDBOX_SECRETS_KEY` | Sandboxes |
| `SANDBOX_CALLBACK_URL` | Sandboxes |
| `SANDBOX_BUNDLE_DIR` | Sandboxes |
| `SANDBOX_DEPLOYMENT_ID` | Sandboxes: installs that share one VM account |
| `RATEL_CLOUD_API_KEY`, `RATEL_CLOUD_URL` | Ratel Cloud services, sandboxes (`ratel`) |
