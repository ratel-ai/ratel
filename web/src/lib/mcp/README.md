# `lib/mcp` (L7)

The MCP server behind `POST /api/mcp`: stateless Streamable HTTP, one JSON-RPC message (or a
small batch) per POST, every operation exposed as its own tool plus `whoami`. It may import any
lower layer and nothing imports it.

| Path | Holds |
|---|---|
| `auth.ts` | who is calling: a project API key (`rtl_…`) resolved to its project, organization and scopes (a key with no MCP scope is refused with 403; `dispatch.ts` asks `mcp:read` or `mcp:write` per tool), or, in an edition that supplies the `mcpOAuth` port, a person who signed in through a browser, with their organizations; without the port any other bearer is refused (owned). `auth-edition.test.ts` pins that seam. A third kind, `project-agent`, is the project's agent (ADR-0016): built in-process, never from a request, bound to its project like a key, refused for organization-scope operations; `project-agent-auth.test.ts` pins it |
| `route-handler.ts`, `transport.ts`, `server.ts` | the POST handler (credential and per-key rate limits, then the limits of the project, of the organization and of the process, the narrowest first, so the keys of one project or one organization share one limit under the process-wide one; body and batch caps, the JSON-RPC envelope), the single-message transport, and the `McpServer` that registers every operation as a tool |
| `dispatch.ts` | one pipeline for every call: scope resolution (a key's project, or an explicit `projectId`), params validation (params with the key `__proto__`, at any depth, are `invalid_params`: a schema would leave that key out), the outcome event; internal failures never reach the client. `OperationContext.call` sends an operation's call to another through the same pipeline, as the same caller on the same project, with the other's view model only when asked (`forView`), and no outcome event of its own |
| `registry.ts`, `operations/index.ts` | `defineOperation`, the domains, and `assembleOperations` (writes can be left out) |
| `operations/edition.ts` | the tools an edition adds through `Registration.mcpOperations` (`lib/contracts/registry.ts`): each validated (a free snake_case id, a 21 to 400 character description, no own `projectId`, no keyword a core tool owns in `naming.ts`, an `after` naming a core tool), published read-only in the `account` domain with the core's `projectId`, and listed after its anchor. A bad one throws, and `instrumentation-node.ts` assembles the list at boot, so it stops startup. `edition.test.ts` pins placement, schema, stage, dispatch and each refusal (owned) |
| `errors.ts`, `serialize.ts`, `windows.ts`, `public-origin.ts` | the error codes and bodies, row caps and truncation, time windows, the origin a client reached (the caller's address is `platform/http/client-address.ts`, which ingest limits share) |
| `naming.ts` | the routing and family keywords and the internal product names a tool id must not use (owned; `operations/naming.test.ts` enforces it) |
| `operations/scope.ts` | `list_projects`, `get_project_overview`, `describeCaller` for `whoami` |
| `operations/catalog.ts`, `writes.ts`, `writes-runtime.ts` | skills and tools as declared and as observed; the skill writes, imports and runtime overrides. The runtime events, the tool call figures, the joins and the skill run counts are read from ClickHouse by `operations/trace-events-clickhouse.ts` (`onTraceStore`). The SDK sources stay in Postgres. `trace-events-clickhouse.integration.test.ts` runs these operations on seeded ClickHouse rows |
| `operations/onboarding.ts` | the onboarding flow (`/onboarding`): `onboarding_setup_guide` (the guide, `console/onboarding/flow/guidance.ts`), `create_project` (the console's project creation without a key, plan cap included; a signed-in person only, never a project key), `onboarding_status` (each step done, running, todo or skipped, in the order of the plan (ADR-0040), then the steps that no card has, the next one, `card`: the setup card that the person has in front on the Overview, with its place in the count, a person's step as `personStep` and `consoleUrl`, the traces step as `ratel connect`), `onboarding_skip_step`. Listed only with `onboardingFlow` on for the caller |
| `operations/agent-config.ts` | prompts and models (ADR-0019): `list_prompts`, `get_prompt`, `create_prompt`, `edit_prompt`, `publish_prompt`, `archive_prompt` and the same six for models, the actions of the Prompts and Models pages; listed for every caller. `list_prompt_versions` and `publish_prompt` with `version` (restore) keep and use a prompt's history (ADR-0030); a proposed candidate is published only by `decide_fix_request` with `publish: true` (Approve & publish), and `publish_prompt` refuses a `candidateId` |
| `operations/observability.ts`, `calibration.ts` | traces, spans, cost by day and by tool, ingest diagnostics; experiments and their mismatches |
| `operations/improvement.ts`, `joins.ts`, `tool-explorer.ts`, `tool-crafter.ts` | match quality runs and proposals, the improvement signals, tool co-usage and transitions, the drafted fixes and `generate_tool_crafts` |
| `operations/account.ts` | `get_flag_status` (the deployment's core flags, by key: `rankingCatalogDrift`, `mcpApps`, `sentimentAnalysis`, `hallucinationDetection`, `piiRedaction`, `sessionIssues` and `sessionIssueModel`), `get_quota_status` (the entitlements port: limits with `"unlimited"` for no cap, the match quality run budget, and a `plan` block when the edition has plans; the demo project is free; its hint names `get_embedding_usage` only when the edition lists it), `get_job_status` (owned) |
| `operations/runs.ts`, `health.ts`, `intents.ts`, `quality.ts`, `ranking.ts`, `experiments.ts`, `developer.ts`, `ship.ts` | the console's other pages as tools: runs, spans, logs, turns, sessions and trace comparisons; Agent health, issue examples, self-corrections and, behind `sessionIssues`, the Session issues page (`get_session_issues`: listed only with the switch on for the caller, `session-issue-tools.ts`; its `href` is Agent health with `sessionIssues` on; with `sessionIssueModel` on it lists the questions a model read over the runs as `readByModel`; the summary and evidence of an issue follow `content-access.ts`); intents; Quality and its description rewrites; the adaptive-ranking graphs; experiments and selections; SDK events, API keys and setup; shipments and lineage |
| `operations/show.ts`, `show/blocks.ts` | `show`: a card of 1 to 4 blocks (number, chart, table, run, health, dashboard) for the `show` view (`mcp-apps/views/show`). Each block is read by the operation that reads it (`query_monitoring`, `get_run_summary`, `get_agent_health`, `get_dashboard`) through `OperationContext.call`, with that operation's scope, flag and access checks; a block that fails refuses the card and names the block (`blocks[1]: …`). `data.summary` names each figure the card shows; the blocks go to the result's `view` only. `viewsOnly`: listed only to a client that shows views, with `mcpApps` on (`apps/README.md`). The console has no such card: `MCP_ONLY` in `operations/monitoring/parity.ts` |
| `show/stage.ts`, `show/cards.ts`, `show/schema.ts` | the pinned card, with `mcpApps` on: the person pins a card that `show` drew in the side panel, and while it stays pinned `show` in the same chat changes it and the chat gets one line that points to it. No chat id comes from the host: the first `show` of a chat names a token (`c_` and 8 hex) that the model passes back as `chat`, and a call without it, or from another chat, draws its own card. `update_pinned_card` changes it and draws nothing in the chat; with nothing pinned it refuses. The view reads its card with the app-only `stage_get`, which keeps it pinned (`pinned_until`, 45 s). The cards live in `mcp_show_cards`, with their chat and one owner per caller (`user:<id>`, or `project:<id>` for a key), and go a day after their last change. `server.ts` registers the three tools; `server.view-meta.test.ts` covers them |
| `operations/content-access.ts` | which tools may show captured content, and the marker for what is withheld |
| `telemetry/` | each tool call as an `execute_tool` span with its arguments and result (`trace-tool-call.ts`, owned for one comment; `session.ts`: the client (`ratel-project-agent` for the calls of a project's own agent), credential and session ids), sent only to a Ratel project of its own (`export.ts`, owned: off unless `RATEL_SELF_TELEMETRY_MCP_API_KEY` and `RATEL_SELF_TELEMETRY_ENDPOINT` are both set, no default destination), through the text guard of `lib/platform/otel/text-guard.ts`. A tool over the agents' records has `agentText` (set in `operations/index.ts`): where the edition has a rule, its call exports no text |
| `launch-access.ts` | the app's allowlist at the MCP door: a project key passes, a signed-in caller is decided by the edition (owned) |
| `operations/members.ts` | `list_members`, `change_member_role`, `remove_member` and `revoke_member_invite`: the open-source edition's Members page (ADR-0027) as tools, listed in that edition only. Each calls the page's action (`views/members/actions.ts`) with its check: an organization admin who signed in, never a project key. Making an invite link is console-only: the link is a secret |
| `operations/ratel-cloud.ts` | `get_ratel_cloud_status`: the Ratel Cloud section of the organization settings as a tool, through the page's own read (`views/sandboxes/ratel-cloud-status.ts`): connected or not, the services that are on, the quotas, what leaves the install for each service, the provider of the sandboxes and the equal choices. No key: no request to Ratel Cloud. It never gives the key. In the Cloud composition it gives only `available: false` and a message: no provider, no choice. `get_ratel_cloud_simulated` and `set_ratel_cloud_simulated`: the project's setting `Use Ratel Cloud for simulated sandboxes` (`views/repositories/ratel-cloud/`), as the wizard and the settings section read and change it (`setRatelCloudSimulatedAction`); a project admin to change it |
| `operations/sandboxes.ts` | `sandbox_list`, `sandbox_get_version`, `sandbox_run`, `sandbox_get_run`: find a pushed agent version, read how to call it, run it with one input and read the result. Listed only with the `evals` flag (one flag for the sandbox and the evals); each tool also asks the `sandboxes:*` key scope of its REST route |
| `operations/evals.ts` | `evals_*`: save a sandbox run as a case, create and edit an eval (`evals_create`, `evals_edit`: a runtime, a dataset or a new query, a matrix, library scorers), start an eval run (with rows and scorers for that run only), read it and its trials, compare two runs, pin and unpin the baseline. `evals_setup_guide` returns the ordered steps from an agent to a pinned baseline (`views/evals/setup-guide.ts`, the same text as `GET /api/v1/evals/setup-guide`, scope `evals:read`; a test checks each tool id it names). The route with `?skill=ratel-lift` serves the lift skill file that `ratel init` writes (`views/evals/lift-recipe.ts`). `evals_get_run` says `isBaseline` when the run is the pinned baseline (its `baselineRunId` is then null). These tools say in their first sentence that they are the sandbox evals, not the `run_eval` fix gate (`naming.ts` `EVAL_GATE_TOOLS`). Listed only with the `evals` flag; each tool also asks the `evals:*` key scope. Captured text follows `content-access.ts` |
| `operations/eval-datasets.ts` | `evals_list_datasets`, `evals_get_dataset`, `evals_create_dataset`, `evals_add_dataset_row`, `evals_remove_dataset_row`, `evals_preview_dataset` (what a query reads now; captured text), `evals_list_scorers`, `evals_get_history`. Behind the `evals` flag, with the `evals:*` key scopes; the writes call `views/evals/actions.ts`, as the Datasets page does |
| `operations/root-causes.ts` | `get_root_causes`: Root cause analysis as the console's panel shows it (reasons, root causes, each root cause's tasks with every turn id and the failing turn), over `loadRootCauses`, always listed and refused (`sentiment_analysis_off`) while `sentimentAnalysis` is off, on the plan's window, with the panel's filters. With `sessionIssues` on, each root cause lists its `issues` (`operations/task-issues.ts`). A task's first request follows `content-access.ts`. `get_turn` (`runs.ts`) adds `task`: why its task was not completed and the calls behind the cause (`views/traces/task-outcome.ts`) |
| `operations/archive.ts` | `set_issue_archived` (a session issue by `kind:subject`, or an Agent health issue by `health:<id>`) and `set_fix_archived` (a `session:`, `craft:` or `rewrite:` fix), both `mutates`: archive or put back, through the console's own writes (`views/fixes/archive.ts`). Behind `sessionIssues`: listed only with it on for the caller, and a call while it is off for the project refuses with `forbidden` and names the flag. `get_session_issues` and `list_fixes` leave archived items out with it on, and list them apart with `includeArchived`; `dismiss_fix` and `set_health_signal_hidden` are unchanged |
| `operations/task-economics.ts` | `get_task_economics`: traffic, successful tasks, the success rate and the cost per successful task of a window (totals, the change from the previous window, average tool calls and cost by status, by UTC day and by intent, coverage and notes), from the one loader the console reads (`views/health/task-economics/`, ADR 0038). Refused with `forbidden` while `sentimentAnalysis` is off; the window is cut to the plan's Agent health window; intent names follow `content-access.ts`. With `sessionIssues` on, `fixFirst` names the issues behind 80% of the failed tasks; the console does not show it |
| `operations/task-issues.ts` | what the three operations above say of the tasks behind issues, from the console's own report (`views/health/task-issues/`, ADR 0037): `issues` in `get_root_causes`; `taskImpact` (tasks, shares, `fixGain` or `sinceFix`), `href` and the `tasks` totals in `get_session_issues`; `fixFirst` in `get_task_economics`. Absent with `sessionIssues` or `sentimentAnalysis` off |
| `operations/issue-finding.ts` | `record_issue_finding` and `propose_session_issue`: the Project Agent records what it found in an investigation of a stored session issue, and proposes a new issue from a sweep of runs (`views/health/issue-judge/`). Only the run's own thread may call them; listed only in the Project Agent's toolset (`projectAgentToolset`) with `sessionIssueModel` on, never over the MCP route |
| `operations/session-issue-tools.ts` | `sessionIssueToolsForCaller`: which session issue tools a caller is offered (`sessionIssues`, and `sessionIssueModel` for the agent's tools), decided for a project-bound caller's organization or any of an OAuth caller's; a failed decision hides them. The MCP route and the agent toolset both read it |
| `operations/loop/` | the improvement loop as tools, listed for everyone with app access with its tasks (`tasks.ts`: task pages, scorers, eval sets, simulations, drafted tests) and fix eval sets (`eval-sets.ts`): `list_tasks`, `get_task` (a task's scorers, score series and eval set), `list_insights`, `list_fixes`, `get_fix`, `get_eval`, `run_eval` (a fix with tasks is simulated once per task, `operations/loop/task-simulation.ts` reads the runs), `create_experiment`, `mark_fix_shipped`; each result names its source one step back, and the writes record lineage |
| `operations/monitoring/` | custom monitoring as tools (owned): `scorers.ts` (`list_scorers`, `get_scorer`, `test_scorer`, `change_scorer`), `alerts.ts` (`list_alerts`, `get_alert` (each fire with its `tracesHref`), `get_alert_traces` (the traces of a window that fail the rule's per-trace check: the Traces and Explore links and the RQL text, `views/alerts/trace-check.ts`), `change_alert` (with the `dashboardIds` it pins), `list_incidents` (one alert's with `alertId`), `get_incident` (the incident page's read model, `views/incidents/page.ts`: its timeline, its window, its traces and matching traces links, Open in Explore and its related dashboards on its window), `list_alert_destinations`, `change_alert_destination`, `list_slack_channels`), `locations.ts` (`get_location_attributes`, `change_location_attributes`), `properties.ts` (`list_trace_properties`, `change_trace_property`: the trace properties; the list gives `indexing`, the used count, the limit and the notice; at the limit a change is refused as `quota_exceeded` with the reason `limit`, the edition's notice, and its action as `personStep` and `consoleUrl`), `attribute-mappings.ts` (`get_attribute_mapping`, `change_attribute_mapping`: the project's own keys of a concept, ADR-0026, `session` or `decision`; the first previews keys on stored traces and changes nothing), `dashboards.ts` (`describe_monitoring_schema`, `query_monitoring`, `list_dashboards` (it gives a project its default dashboards one time), `get_dashboard`, `change_dashboard`, `import_dashboard` (from a document or a template), and `list_dashboard_templates` (optional `search` and `category`, in the order of the console's templates page, `templates/browse.ts`); `results.ts` caps a result and says it in one line), `rql.ts` (`describe_rql_schema`, `list_attribute_keys`, `run_rql`, see below), `ask.ts` (`draft_widgets`: RQL widgets drafted from words, `views/ask`; it saves no widget, stores the ask, and counts against the limits of Ask in words: a model call on the organization's budget, so it mutates and an API key needs `mcp:write`; `suggest_prompts`: the prompts the dialogs propose), `agent-drafts.ts` (`draft_alert` and `draft_scorer`: one alert or one scorer drafted from words on the project agent's model, `views/alerts/draft-actions.ts` and `views/scorers/draft-actions.ts`; they are listed with the onboarding tools and save nothing; the alert's model picks a metric and never writes RQL; each is a model call Ratel pays for under the limits of Ask in words, so they mutate). Each calls the same action as the console's server action (`deps.ts`: the caller in the session's place, and the refusals as MCP errors). No result holds a secret, and a param an operation names in `secretParams` is left out of the call's telemetry. `parity.ts` maps each console action of these modules to its operation, and `parity.test.ts` fails for one without |
| `apps/` | MCP Apps (SEP-1865): the `ui://ratel/<view>` resources built by the `@ratel/mcp-apps` package (repository root `mcp-apps/`) and the tools bound to them, behind `mcpApps` (`apps/flag.ts`, owned); with the switch off the server is what it was, pinned by `route-handler.apps.test.ts` and `__fixtures__/flag-off-protocol.json` (owned). See `apps/README.md` |
| `stages.ts` | which loop stage (Monitor, Insights, Improve, Ship) each tool belongs to, published as `_meta["sh.ratel/stage"]`; `toolStage` also reads an edition tool's own stage |
| `operations/project-agent.ts` | `send_agent_message`, `list_agent_threads`, `get_agent_thread`, `get_agent_usage` (tokens and cost per agent for admins and keys, and the limit state): the project's agent (ADR-0016). Listed for every caller; the project agent's own toolset leaves them out (`projectAgentToolset`); each calls `lib/agents/threads/actions.ts`, as the Agent tab does |
| `operations/agent-routines.ts` | `list_agent_routines`, `create_agent_routine`, `change_agent_routine`, `enable_agent_routine`, `disable_agent_routine`, `run_agent_routine`, `list_agent_routine_runs`: the agent's routines and their run history (status, cost, cards, trace link to Ratel's own project). Listed for every caller, and in the Project Agent's own toolset too (`projectAgentToolset`). The two lists lead with a `summary` and render in the `list` MCP App view |
| `operations/agent-cards.ts` | `list_agent_cards`, `get_agent_card`, `resolve_agent_card` (accept, reject with feedback, ack, skip, defer; a second resolution is a `conflict` that names who resolved it first) and `change_agent_card_settings`: the cards of Needs you (spec section 8). `get_agent_card` and `resolve_agent_card` take the full card id or its short id (the first 8 characters; an ambiguous one is `invalid_params` and asks for the full id). Ratel's own cards come with `setup` (`lib/agents/cards/setup.ts`): the step of the setup in front, with its `progress`, a card of the edition that is out of the count, or the GitHub offer of a project from before the setup. They are not in `count`, and only `skip` applies to them. Same flag and listing as `project-agent.ts`; each calls `lib/agents/cards/actions.ts` with the surface `mcp`, as the Overview widget does with `ui` |
| `operations/params.ts`, `mutation-errors.ts` | the shared `projectId` and end-user params; mutation failures as operation errors |
| `connect/snippets.ts` | the MCP connection guide's (Integrations, and a project's MCP page) copy-paste client configuration (Claude Code, Claude Desktop, Cursor / VS Code, CI), the worked example and the capability groups; `page-contract.test.ts` keeps the page's tool names real, `connect-ui.test.ts` the connect panel with and without browser sign-in (owned snippets, see below) |

## Content access

Captured text is the words of a customer's traffic (prompts, messages, tool arguments and results,
search queries, error messages) and text that a model wrote from them (names of intents and tasks,
summaries, reasons, drafts). Each operation declares what its answer can hold of it, in the required
field `contentAccess`:

| Value | Meaning | An API key with no content access |
|---|---|---|
| `none` | No answer holds captured text, for any params | Uses the tool |
| `checked` | The operation asks `operations/content-access.ts` for each caller | Uses the tool. The text is left out (`contentWithheld: true`) or the params that read it are refused |
| `required` | The answer can hold captured text | Is refused by `dispatch.ts` (`contentAccessRefusal`): `forbidden`, reason `no_content_access`, with the person's step |

An API key has content access with its `content:read` scope, in a project with content reading on. The
setting is read only for a key with the scope, on a tool that requires it. A signed-in member and the
Project Agent use each tool.

- Any other value refuses as `required` does, so a tool is closed until somebody marks it. An
  edition's tool without `contentAccess` is `required`.
- An operation that calls another (`OperationContext.call`) gets the other's own check.
- `tools/list` lists each tool, as it does for the scopes of a key: the call is refused, not the
  listing.
- A query that is not RQL text has its check in `runnableQuery` (`synthesis/metrics/content-access.ts`):
  a funnel step on a key that is not safe or indexed, the start `intent` and the kind `clusters` are
  refused. In a dashboard, only the widget that reads them is.
- A card of `show` keeps what its blocks read, so the keys with no content access have cards of their
  own (`show/cards.ts` `cardOwner`).

`operations/contract.test.ts` pins the value of each tool. `operations/content-marks.integration.test.ts`
puts a marker in each place that stores captured text, calls the `none` and `checked` tools with two
keys that have no content access, and finds no marker.

## Explore through MCP

Explore (`views/explore`) stores nothing, so an agent has it with three operations that take the same
query object. `query_monitoring` runs one query, or two to four panels with `queries`, under one
window and one set of filters; its `href` is the Explore page with the same panels, filters and
exact window, and a host with views draws the panels side by side. The filter of a query is a list of
clauses that must all match: its own properties, then each one of `and`. All clauses with the filters
of the dashboard or the call are 3,072 bytes of JSON at most. With `as: "sql"` it gives
the RQL text of a lone metric query instead of its numbers: the query of kind `sql` with its `form`
that a metric widget keeps (`views/dashboards/metric-rql.ts`). Every metric has one. A widget given
as kind `metric` (change_dashboard, import_dashboard) is kept as kind `sql` with its form, and
get_dashboard gives it so; its summary says its numbers as the metric does. A flow, step flow,
funnel or geography query with `groupBy` gives kind `grouped`: each value with its traces,
its numbers in one line and its result, and `leftOut`; get_dashboard lists the values of a grouped
widget (`groups`, `leftOutValues`).
`change_dashboard` (`create`, `add_widget`) saves a panel, and `change_alert` (`create`) watches an
ungrouped metric. `EXPLORE` in `operations/monitoring/parity.ts` is that list, and the parity test
fails for an action of the page that is not in it.

## RQL through MCP

RQL (Ratel Query Language, `synthesis/rql`) answers a trace question that no query kind has. Three tools in
`operations/monitoring/rql.ts` give it to an agent:

- `describe_rql_schema` gives `describeRqlSchema(properties)`: the tables (`events`, `traces`, `scores`,
  `sessions`, `users`, `prompts`), their columns, the functions, the operators, the limits, the rules,
  examples, and the trace properties of the caller's project only (`properties.indexed`, which
  `properties['name']` reads, and apart `properties.detected`). `safeAttributeKeys` are the attribute keys
  that a caller with no content access reads.
- `list_attribute_keys` gives the keys that `attributes['key']` reads in the caller's project
  (`synthesis/traces/attribute-keys.ts`). The console's RQL field reads the same keys for its completion
  (`listAttributeKeysAction`, over 30 days, 200 keys). `list_trace_properties` cannot: it lists only the keys a
  project can index, so it leaves out `gen_ai.*`, `ratel.*` and the other keys a span row keeps. It
  takes `since`/`until` (default: the last 24 hours; a longer window is cut to 30 days) and `limit`
  (100 keys by default, at most 200; more keys mark the result `truncated`). One ClickHouse
  statement on the project's spans: it reads the newest 5,000 spans of the window and expands the
  attributes of those rows only, so its cost does not grow with the window. `sample.complete` is
  false when the window holds more spans. Each key has `spans`, `share`, `types` (the `type` of
  RQL's `events`) and `distinctValues`. It has `values` (the 3 most frequent, cut to 80 characters)
  only when the values repeat (at least two spans per distinct value) and the key holds no captured
  text, credential, location or identity; else `valuesWithheld` says why.
- `run_rql` takes `text`, an optional `rqlVersion` (default: the current one) and `since`/`until`
  (default: the last 24 hours; a window over 30 days is refused, but one that is at most 10 minutes longer is read whole). It runs kind `sql` of the query
  object through `runQuery` with `purpose: "agent"`, the same path as `query_monitoring` (whose
  kind `sql` reads up to 372 days, as the console), and gives `summary`, `columns`, `rows` and
  `truncated`. The `table` view of `mcp-apps/` draws it.

`query_monitoring` runs a lone query of kind `sql` too and gives its table; a panel of `queries`
cannot be one. `query_monitoring`, `change_dashboard` and `change_alert` take a trace property in a
filter (`filters.properties`, `filters.withoutProperties`, on every kind with a trace filter, and in
the filters of a dashboard and of `query_monitoring`) and in a metric's group-by (`{ "property": "<name>" }`). A property
that is not indexed is refused with the reason `property_not_indexed`, its name and the fix, by
`run_rql` and by `query_monitoring`. `describe_monitoring_schema` lists kind `sql` in its catalog.

An RQL error reaches the agent as the compiler or the runner wrote it: its code as `reason`, its message, and its `fix` (`deps.ts`, `queryRefusal`). RQL text follows the content access of the caller (`rqlContent`, the rule of `content-access.ts`): a read of captured text without it is `forbidden` with the reason `no_content_access` (`synthesis/rql/README.md`, Content access). The console
has no RQL page yet, so `MCP_ONLY` in `parity.ts` lists the three tools with that reason.

## When a person must act

Some refusals only a person can lift: a secret to set, an image to push, content reading to turn on.
Their error carries `personStep`, a sentence the agent relays, and `consoleUrl`, the console page
where it is done (`errors.ts` `needsPerson`, `operations/person-steps.ts`). The link is built on the
configured public origin (`public-origin.ts` `consoleUrl`) and is left out when a deployment has
none. `sandbox_run` and `evals_start_run` name missing secrets and link the sandbox's Secrets
section; no ready version says `ratel push` and links Sandboxes, except when the
newest version failed and its secrets are not set: then `not_ready` names them, links the Secrets
section and says to push again after. A version that the call names or the eval pins, or a newest
version that still builds, is no person's step: `not_ready` carries its `versionStatus`, and the
message says to wait for it or to run another version, since a push makes a new one. A refused copy of
captured text links project Settings, and a result with text withheld adds that link to its hint.
`list_traces` and `evals_preview_dataset` with text withheld also return `personStep` and
`consoleUrl`, from one helper (`content-access.ts` `contentPersonStep`).
A secret is named, never valued: no result carries a value.

## Adding an operation

The parity rule is in the repository's `AGENTS.md`. Declare the operation with `defineOperation` and
list it in `operations/index.ts`, `stages.ts` and `operations/contract.test.ts`. Decide its
`contentAccess` from its code, and give `operations/content-marks.integration.test.ts` its params:
when you are not sure, it is `required`. Map the console
action it stands for in `operations/monitoring/parity.ts`. Regenerate the tool list with
`UPDATE_MCP_TOOLS_FIXTURE=1` on `route-handler.test.ts`. A figure the person looks at is a block of
`show` (`show/blocks.ts`).

## Owned files

Notes on the files marked owned above, and a few others.

- `auth.ts`: this file hands a
  bearer that is not a key to `composition.mcpOAuth` (`lib/contracts/mcp-oauth.ts`) and builds
  the `oauth` arm of `McpAuthContext` from the answer (the provider's id is `externalUserId`),
  with two refusals: an invalid token, and an identity with no account yet. The
  open-source edition has no such port, so the default verifier refuses any bearer that is not a
  key, with no provider call. The arm stays declared either way, so every project-scoped tool
  keeps its explicit `projectId` and the copied dispatch, route handler and tests compile
  unchanged. The organization on the context is `McpOrganization` (id, slug, the plan from the
  entitlements port).
- `naming.ts`: no routing keyword points at `get_embedding_usage`, which only an edition lists.
- `operations/account.ts`: no `get_embedding_usage`; the Embedding API and its credit ledger are
  the edition's, which adds the tool through `operations/edition.ts` (Cloud: `ee/src/src/apis/mcp`),
  and `get_quota_status` gives its hint pointing at it only then.
  `operations/contract.test.ts` and `compatibility.test.ts` pin the core's surface, without it.
- `operations/index.ts`: also places the edition's tools (`operations/edition.ts`).
- `operations/agents.ts` and `operations/mcp-servers.ts`: no gate. The four tools are on for
  every project, as their pages are.
- `operations/overview.ts`: `get_overview` and `change_overview_layout`, the
  Overview and its layout through the web's own loader and action. `get_overview` with `widget` reads one widget alone, with only its own reads, also when the person removed it.
  A dashboard widget is named by `dashboardId` and `widgetId` in place of `widget`, in both operations:
  `dashboardWidgets` has the numbers as `query_monitoring` gives them, or why there are none. A new
  widget needs an entry in `WIDGET_DATA` and no operation. `list_overview_changes`,
  `undo_overview_change` and `restore_overview_layout` are the web's History, Undo and Restore; the
  last two need the revision that the agent read, and answer `conflict` (`stale`) on another one. An API key reads the default layout, cannot change one and has no history.
- `apps/flag.ts`, `apps/apps.test.ts`, `apps/README.md`, `route-handler.apps.test.ts` and
  `__fixtures__/flag-off-protocol.json`: MCP Apps are one switch for the deployment,
  `mcpApps`, with no lookup per project key or person. The fixture is captured from
  this server with the switch off.
- `route-handler.test.ts`: the verifier-crash fixture names no vendor.
- `operations/loop/fix-requests.ts` and `fix-requests.test.ts` (RTL-2302): `list_fix_requests` and
  `decide_fix_request` (`approved`, `rejected`, `input_given`, or `handed_off` for a fix handed to a
  coding agent), listed only for a caller with `fixRequests` (`fixRequestsForCaller`, the
  `fixRequests` assemble option). With the switch on, `list_fixes` and `get_fix` add a fix's
  `stage`, `attention`, `fixKey` and `pendingRequest` (`get_fix` also its `requests`).
- `operations/loop/prompt-edits.ts` and `prompt-edits.test.ts` (RTL-2303, ADR-0030):
  `propose_prompt_edits` (queues the drafts) and `open_prompt_edit_pull_request` (a prompt in code),
  listed with the fix request tools (`fixRequests`). `get_fix` of a `prompt:<id>` fix returns the
  change as `prompt_edit`: the base version, the candidate, the runs and where the version comes
  from (`versionSource`: `sdk`, `text_match` or `live_at_time`, ADR-0030).
  `test_fix` (RTL-2304, `views/fix-tests/actions.ts`, the Test button of the panel) starts the
  fix's sandbox test: the eval run on the base version and on the candidate, each pinned, on the
  same cases. `get_fix` returns the test as `test` (method, gates, changed cases, next action),
  apart from the live metrics. `sandbox_get_run` returns the run's agent-config reads as
  `agentConfig`, with a warning when a pinned run used its code fallback (#810).
- `operations/loop/index.ts` and `loop.test.ts`: `mark_fix_shipped` loads the task loop's shipment
  record (`views/task-evals/ship.ts`), so it queues the post-ship measures. `list_fixes` and
  `get_fix` return a fix's newest draft (`lib/views/fix-drafts`), and a ready draft supplies
  `get_fix`'s change. `stages.ts`: no map entry for the tools an edition adds (embedding and Tool Picker
  usage); each carries its own stage, which `toolStage` reads. `route-handler.ts` and `server.ts`:
  the server name, its instructions and the bearer realm take the edition's `productName`
  (`ratel` and "Ratel" without one), signed-in callers pass `launch-access.ts`,
  and the stage comes from `toolStage`. `__fixtures__/tools-list.json` is this build's tool
  list, regenerated with `UPDATE_MCP_TOOLS_FIXTURE=1`; `route-handler.test.ts` pins it.
- `launch-access.ts` (with its test): a project key passes and a signed-in caller is the
  edition's decision, refused until one is wired.
- `operations/developer.ts` (with its test): no `get_tool_picker_usage`; the Tool Picker and its
  ledger are the edition's, which adds the tool after `list_api_keys`. `operations/health.ts`: imports come from the edition
  (`EditionUi.HealthImports`). `operations/loop/read.ts`: an unknown organization reads the
  entitlements port's default limits. `operations/ranking.ts`: the Boost reads come from
  `views/adaptive-ranking/queries.ts`. `operations/account.test.ts` has the quota cases
  with a stand-in plan table on the entitlements port, and no flag service, wallet or embedding
  usage cases.
- `connect/snippets.ts` and `snippets.test.ts`: with `browserSignIn` (the edition supplies
  `mcpOAuth`) Claude Code, Claude Desktop and Cursor
  sign in through a browser and only CI carries a key. Without it every client carries the
  project key (Claude Code through `--header`, Cursor and VS Code through `${env:RATEL_API_KEY}`
  in `mcp.json`, Claude Desktop through the `mcp-remote` bridge in its config, CI as with sign-in),
  because there is no browser sign-in to offer the interactive clients.

Not here, with a `$why` in the map: `oauth-metadata.ts` and the `.well-known/oauth-*` routes
(OAuth discovery needs the private identity provider). The copied 401 still advertises the
protected-resource metadata URL in `WWW-Authenticate`; the Cloud edition serves it from its own
routes, and nothing serves it in the open-source edition.
