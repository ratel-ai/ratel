# The console

What each page of the console shows, the features and their flags, the proactive agent,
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

With `FF_CONSOLE_REVAMP` on, the project rail has 10 entries instead, in the order of the work. The URLs stay the same:

- **Overview**.
- **Fixes**: **To review** (the Fixes list) and **Shipped** (the Ship page).
- **Agent health**: **Issues**, **Tasks**, **Self-corrections**, and with their flags **Hallucinations** and **Sentiment analysis**.
- **Investigate**: **Traces**, **Agents** (**All agents** and **MCP servers**, with `FF_AGENTS_PAGES`), **Intents**, and **Dashboards** (**All dashboards**, **Explore**, **Alerts**).
- **Set up**: **Evals** (**All evals**, **Datasets**, **Sandboxes**, with `FF_EVALS`), **Catalog** (its pages, then **Search quality**, **Adaptive ranking** and the Cloud APIs pages) and **Settings**.
- The footer: **Ask Ratel** (the Agent page, with `FF_AGENTS`) and **Connect** (the MCP page).

The organization has **Projects**, **Integrations** (MCP setup for Claude Code, Claude Desktop, Cursor and VS Code) and **Settings**, with **Models** (which vendor serves each kind of model), **Slack**, **Ratel Cloud** and a danger zone.

These pages appear only with their [feature](#features-and-flags) on:

| Page | Where | Feature |
|---|---|---|
| **Agent** | Project rail | `FF_AGENTS` |
| **Evals**, **Datasets**, **Sandboxes** | Project rail | `FF_EVALS` |
| **Agents**, **MCP servers** | Under Traces | `FF_AGENTS_PAGES` |
| **Sentiment analysis** | Under Traces | `FF_SENTIMENT_ANALYSIS` |
| **Hallucinations** | Under Insights | `FF_HALLUCINATION_DETECTION` |
| **Repositories** | Project settings | `FF_GITHUB_REPOSITORIES` |

## Features and flags

Tasks, Ship, session replay and the improvement-loop MCP tools are on for every install. Each feature behind a flag has an `FF_*` variable: `1` (or `true`) turns it on, `0` (or `false`) turns it off, and unset keeps the default below. Set it in `.env` and run `docker compose up -d --wait`. The config file key is `flags.<key>` ([web/README.md](../web/README.md#configuration)).

`RATEL_EXPERIMENTAL_FEATURES=1` turns on every feature marked **experimental** at once. It does not turn on the opt-in features, which need settings of their own, and a feature's own `FF_*` value always comes first.

| Feature | Variable | Default | What it needs |
| --- | --- | --- | --- |
| Sentiment analysis (`sentimentAnalysis`) | `FF_SENTIMENT_ANALYSIS` | on | Nothing. Its closed questions about people's words use the decision model (`DECISION_PROVIDER`, or `OPENAI_API_KEY`); without one, the reading is rules and the sentiment lexicon only |
| Hallucination detection (`hallucinationDetection`) | `FF_HALLUCINATION_DETECTION` | on | Nothing. One of its seven kinds needs Sentiment analysis's model answers |
| MCP Apps (`mcpApps`) | `FF_MCP_APPS` | on | An MCP host that shows interactive views |
| GitHub repositories (`githubRepositories`) | `FF_GITHUB_REPOSITORIES` | opt-in | A GitHub App: the `GITHUB_*` settings ([guide](github-repositories.md)) |
| Agents (`agents`) | `FF_AGENTS` | opt-in | Claude: `ANTHROPIC_API_KEY`, or `ANTHROPIC_BACKEND=bedrock` |
| Sandboxes and evals (`evals`) | `FF_EVALS` | opt-in | A VM service: `RATEL_CLOUD_API_KEY` or `BOAT_API_KEY` ([guide](self-hosting/integrations.md)) |
| Eval gate (`evalGate`) | `FF_EVAL_GATE` | experimental | A text model for replays and judged criteria (`ANTHROPIC_API_KEY` or `MODEL_PROVIDER`) |
| Catalog drift (`rankingCatalogDrift`) | `FF_RANKING_CATALOG_DRIFT` | experimental | Nothing |
| Agents and MCP servers pages (`agentsPages`) | `FF_AGENTS_PAGES` | experimental | Nothing |
| One failed-run rule (`unifiedRunStatus`) | `FF_UNIFIED_RUN_STATUS` | experimental | Nothing |
| Health on the shown window (`healthFixedWindow`) | `FF_HEALTH_FIXED_WINDOW` | experimental | Nothing |
| PII Redaction (`piiRedaction`) | `FF_PII_REDACTION` | experimental | `TRACE_SIGNALS_HASH_SALT`, which keys the hashed tokens ([guide](pii-redaction.md)) |
| Runs with no tool calls on Agent health (`toollessRunHealth`) | `FF_TOOLLESS_RUN_HEALTH` | experimental | Nothing |
| Onboarding flow (`onboardingFlow`) | `FF_ONBOARDING_FLOW` | experimental | Nothing |
| `ratel connect` (`agentConnect`) | `FF_AGENT_CONNECT` | experimental | Nothing |
| The Overview's agent without a chat (`overviewSetup`) | `FF_OVERVIEW_SETUP` | experimental | Agents (`FF_AGENTS`) |
| RQL on ClickHouse (`rqlClickhouse`) | `FF_RQL_CLICKHOUSE` | experimental | ClickHouse: `CLICKHOUSE_URL` and `CLICKHOUSE_RQL_PASSWORD`; off without them, whatever is set |
| RQL shadow runs on the other engine (`rqlClickhouseShadow`) | `FF_RQL_CLICKHOUSE_SHADOW` | experimental | The same as RQL on ClickHouse |
| Console revamp: grouped sidebar, renames, page layouts (`consoleRevamp`) | `FF_CONSOLE_REVAMP` | experimental | Nothing. In Cloud, Admin › Flags turns it on per organization (`cloud-console-revamp`) |

An opt-in feature that is off shows what to set on its page. [docs/settings.md](settings.md#feature-flags-one-by-one) describes each flag.

The MCP server lists about 130 tools by default, and about 90 more with all the features on (the agent, sandboxes and evals, GitHub repositories, prompts and models). For the exact list, call `tools/list` on `<BASE_URL>/api/mcp` with a project key.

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
