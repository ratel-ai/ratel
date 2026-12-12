# The console

What each page of the console shows, the features that are off by default, the proactive agent,
and the GitHub and Slack integrations. To install Ratel, see
[Install and run Ratel](self-hosting/install.md).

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

These pages appear only with their [experimental feature](#experimental-features) on:

| Page | Where | Feature |
|---|---|---|
| **Agent** | Project rail | `FF_AGENTS` |
| **Evals**, **Datasets**, **Sandboxes** | Project rail | `FF_EVALS` |
| **Agents**, **MCP servers** | Under Traces | `FF_AGENTS_PAGES` |
| **Sentiment analysis** | Under Traces | `FF_SENTIMENT_ANALYSIS` |
| **Hallucinations** | Under Insights | `FF_HALLUCINATION_DETECTION` |
| **Prompts**, **Models** | Under Catalog | `FF_AGENT_CONFIG` |
| **Repositories** | Project settings | `FF_GITHUB_REPOSITORIES` |

## Experimental features
Tasks, Ship, session replay and the improvement-loop MCP tools are on for every install. The features below are off by default. Add `RATEL_EXPERIMENTAL_FEATURES=1` to `.env` and run `docker compose up -d --wait` to turn them all on. Remove the line (or set `0`) and run it again to turn them off.

To turn on one feature only, set its own variable to `1` in `.env` instead, for example `FF_AGENTS=1`. [`web/.env.example`](../web/.env.example) explains each one.

| Variable | What it turns on | Also needs |
|---|---|---|
| `FF_AGENTS` | The [proactive agent](#proactive-agent): the Agent page, cards, routines and the agent's MCP tools | A Claude key or Bedrock |
| `FF_EVALS` | **Sandboxes**, **Evals** and **Datasets** | A VM service ([Sandboxes](self-hosting/integrations.md#sandboxes)) |
| `FF_GITHUB_REPOSITORIES` | **Settings > Repositories**: linked GitHub repositories, commits as versions, pull request checks | A GitHub App ([GitHub and Slack](#github-and-slack)) |
| `FF_AGENT_CONFIG` | **Prompts** and **Models** under Catalog, and `GET /v1/agent-config` for the SDK | |
| `FF_EVAL_GATE` | Testing a fix on the project's past runs before it ships | A Claude key for the fixes that replay runs |
| `FF_AGENTS_PAGES` | **Agents** and **MCP servers** under Traces | |
| `FF_SENTIMENT_ANALYSIS` | **Sentiment analysis** under Traces, and task completion on Agent health | |
| `FF_HALLUCINATION_DETECTION` | **Hallucinations** under Insights | |
| `FF_TOOL_RUN_INSIGHTS` | Tasks from tool-only runs and agent runs, and an early Agent health reading | |
| `FF_MCP_APPS` | Interactive views (MCP Apps) for MCP hosts that show them | |
| `FF_RANKING_CATALOG_DRIFT` | Adaptive ranking drops tools that the catalog removed and nobody used | |
| `FF_UNIFIED_RUN_STATUS` | One rule for a failed run on every page and MCP tool | |
| `FF_HEALTH_FIXED_WINDOW` | Agent health figures computed on the window they show | |

The MCP server lists about 130 tools by default, and about 90 more with all the features on (the agent, sandboxes and evals, GitHub repositories, prompts and models). For the exact list, call `tools/list` on `<BASE_URL>/api/mcp` with a project key.

They also include PII Redaction: a project's Settings get a **Privacy** tab, where an admin turns on masking of personal data before it is stored. To make only PII Redaction available, add `FF_PII_REDACTION=1` instead. Keep `TRACE_SIGNALS_HASH_SALT` set, because it keys the hashed tokens. See [docs/pii-redaction.md](pii-redaction.md).

## Proactive agent

Each project has a **Project Agent**, shared by its team, and each person has a **User Agent**. The agents work with the same tools as the MCP server, so they can do only what the MCP operations allow. The design is in [ADR-0016](adr/0016-agents-on-the-operations.md), the code in [web/src/lib/agents/](../web/src/lib/agents/README.md).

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

The limits per run and per day (`AGENTS_RUN_BUDGET_USD`, `AGENTS_RUN_MAX_STEPS`, `AGENTS_CARD_DAILY_CAP`, `AGENTS_CARD_MIN_SEVERITY`) and the models (`AGENTS_CHEAP_MODEL`, `AGENTS_STRONG_MODEL`) are in [`web/.env.example`](../web/.env.example). For Slack, set up the Slack app (see [GitHub and Slack](#github-and-slack)).

**On open source, the User Agent's MCP tools do not work.** They need a person's MCP sign-in (OAuth), and only the Cloud edition has it. A project API key is refused. Reach the User Agent through Slack instead.

## GitHub and Slack

Both need `RATEL_SECRET_KEY` (32 characters or more: `openssl rand -hex 32`), which seals the secrets that Ratel stores. Both also need an `https` address that GitHub or Slack can reach: set `BASE_URL` (or `APP_PUBLIC_URL`) to it. On a `localhost` install, Slack alerts can still post through an incoming webhook, and GitHub's webhooks can come through a forwarder.

- **GitHub repositories** (`FF_GITHUB_REPOSITORIES=1` or the experimental switch): link a project to its repositories, find the agents in the code, record the commit behind each trace and comment a before/after on pull requests. You create a GitHub App once, in one click. See [Connect your GitHub repositories](github-repositories.md).
- **Slack**: alerts to a channel, and, with the agent on, cards with buttons and the User Agent in direct messages. A proxy must let Slack's two routes through without a login (see [On a server](self-hosting/install.md#on-a-server)). See [Integrations on a self-hosted install](self-hosting/integrations.md).
