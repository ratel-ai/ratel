# `lib/views` (L6)

The read models behind the Agent health, Intents and Traces turn pages, and the improvement
loop's modules that read and write beside them (lineage, a fix's shipments, the eval gate): what each page loads,
in which order, with which fallbacks, and the pure functions that turn rows into the words,
numbers and layouts the components draw. Nothing here imports a component or a page; the pages
(`app/(console)/project/[projectId]/{health,intents,traces/turns}`) and the components land with
the console pages and call into these modules. Export names follow upstream so copied call sites stay
identical.

| Folder | Holds |
|---|---|
| `health/` | `agent-health-flag.ts` (upstream's Agent health flag, always on, so copied callers keep their call); the Summary: `page-model` (every read, each one degradable), `page-state` and `page-state-copy` (the state machine: nothing yet, building, too few turns, outside the window, ready, and its copy), `low-confidence-copy` (apart, so an MCP App view can bundle it), `unlock` (the one rule for whether Agent health is open, a computed reading at its own floor, low-confidence floor included: the page, the MCP hint and both Overviews' Needs attention read it, and its progress line, "Agent health unlocks at 50 turns · 36/50"), `tiles`, `shape-*`, the flow journey (`flow-*`), `ledger-facts*` (what the ledger holds per day), `issue-examples`, `evidence`, `source-mode`, `workflows-view`, `reading-request`; the public share link's read: `shared-load` (owned: the redacted model behind a link the edition resolved, cut to the plan, built at most once a minute per link, and the `publicLoadOverrides` the member report shares), `shared-page-load` (owned: one read per request through `EditionUi.HealthShare`; null, so a 404, without the slot, for an unknown link or on a failure); `shared-load` (owned) carries the Health score on a link's model. The link opens upstream's interactive page under its share bar, which leads with the score; `share-paths` (the page, its report and the member report), `share-window` (the member dialog's link, its window cut to the plan as the public page opens it) and `share-preview` (link unfurlers are not views) |
| `health/signals/` | an issue told as claims (`claims-*`, `story`), the signal rows as the page reads them (`page-view`), the OTel and linked metrics |
| `health/self-corrections/` | the Self-corrections page and card: `page-load`, `page-model`, `page-queries`, `example`, `paths` (with the redirect from its old address under Agent health). `card` also has `readSelfCorrectionRate`: the page's headline counts alone (turns and self-corrections over a window, unfiltered), which the Tasks tile shows so both read the same number. `loadTasksInputs` reads it only with `selfCorrectionsTile` (the Tasks list and `list_tasks`), never for a task's page, Agent health or scorers |
| `health/summary/` | the issues' links into Fixes (`fix-links`) |
| `tasks/` | Tasks: `model` (the list and a task's page; self-corrections are per 100 turns everywhere, a task's run being one turn, and the list's tile is the Self-corrections page's own headline over `correctionsWindowFor`'s window), `page-model` (the reads), `queries`, `issues`, `session`, `examples`, `flow-layout`, `status` (Watch at 25 self-corrections per 100 turns: the share of turns at which the `self_correcting` issue first fires, 5 of 20), `format`, `paths` (with `topLevelTasksHref`). The top-level Tasks pages (`app/(console)/(stage-spine)/project/[projectId]/tasks`: the list, a task with its scorers, eval set and run-to-test, its simulations) are on for everyone, as upstream (RC-270), with the task loop's parts behind `evalGate`; Agent health › Tasks redirects there |
| `fixes/` | Fixes, the one list of changes the pages link an issue to: `build` (the model), `load` (the reads), `record-shipment` (the one way a fix is recorded as shipped, for `mark_fix_shipped` and the Mark as shipped button: the shipment, its lineage and `fix_shipped`) and `mark-shipped` (the button's server side), `select`, `groups`, `effect`, `acted`, `skill-gaps`, `topics`, `copy`, `kinds`, `href`; the Improve → Ship half: `schema` (`fix_experiments`, `fix_shipments`, `fix_shipment_tasks`), `loop-queries` (the experiments declared for a fix and the record that it shipped) and `shipped` (which fixes shipped, derived from those rows) |
| `lineage/` | where each object came from, Monitor → Insights → Improve → Ship: `types` and `refs` (a `LineageRef`, where it opens), `resolve` (one step back, the whole chain, and `recordLineage`), `shipments` and `trail` (the Ship page's list and a shipment's trail), `turn-traces`, `plan`, `stages`, `route` (the lineage endpoint's logic, every boundary injected), `schema` (`lineage_links`). The Ship page, `GET /api/projects/<id>/lineage`, the rail grouped by stage, the source links and the shipped marks are on for everyone, as upstream (RC-270). `loop-refs.ts` (upstream's `mcp/operations/loop/lineage.ts`, here so the fixes module can read it) names a fix, its insight, experiment and shipment as lineage refs |
| `sandboxes/` | Ratel sandboxes (the `evals` flag, which gates the sandbox and the evals together): the push API and its versions (`push-api`, `domain/`; with `githubRepositories`, a push's `git` from `ratel push --ci` is handed to `repositories/push`), the image build job (`image-build-job`: a prepare VM with no secret saved as the snapshot, then the smoke check (`smoke-check`) in a second VM from it, with a run token for its simulated tool calls while the version prepares), the handle of a VM that refuses a snapshot after a secret (`vm-session`; a test fails on a provider `startVm`, `saveSnapshot` or `writeFile` call outside it and the adapters), the daily budget of VM starts that each prepare, smoke and run start takes before it starts (`vm-starts`), sealed secrets (`secrets-api`), runs (`runs`, the runs API `sandbox-runs-api` and the console's `runs-api`): a warm VM of the version for a few runs, a new container for each run (`container-run`, which the smoke check shares), the sweep of idle, timed-out and unknown VMs (`run-sweep`) and the run token as the trace key of the agent and the key of its simulated tool calls (`run-token`), the page's model. `ports/` and `adapters/`: the provider (`ratel-provider` on the VMs of Ratel Cloud, the VM service, or `local-docker-provider` on the local Docker daemon for development and proof, picked in `provider-from-env`; `provider-choices` and `ratel-cloud-status`, the Ratel Cloud section of the organization settings; see `sandboxes/README.md`), the bundle store, the Postgres stores (versions, runs, run VMs). Other modules import `index.ts` only |
| `evals/` | evals on Ratel sandboxes (the `evals` flag): cases and their frozen versions (`domain/case`, `domain/from-turn`, `cases-api`), made from a trace turn (`turn-content`) or from nothing, the scoring of a trial (`domain/score`, `judge`), experiments and their trials (`experiments`, `experiments-api`, `register`: a drain step moves them), the pinned baseline and the comparison with it (`domain/compare`, pure, with the rule of the verdict; `baseline`, `baseline-api`), datasets (`domain/dataset`, `datasets`: resolve and preview a query) and runs of one eval (`eval-runs`), the score history (`history-view`), the actions of the Datasets and Evals pages that the session routes (`console-api`) and the MCP operations share (`actions`), the rules of the dialogs (`eval-form`, pure), the pages' models (`datasets-page`, `evals-page`, `eval-page`, `run-page`, `score-chart`; `run-comparison`: a run against another run of its eval, for `?against=`), their server reads (`pages-load`, `recent-turns`) and where the old addresses lead (`old-addresses`; the old comparison keeps `against`). `ports/` and `adapters/`: the Postgres stores and the judge. It uses `sandboxes/index` only. Scorer definitions come from `scorers/` |
| `eval-gate/` | a fix tested before it ships, on the project's own past runs: `service` (the eval set, a simulation, the badge), `store` and `schema` (`fix_eval_sets`, `fix_eval_cases`, `fix_eval_runs`), `runs` (the runs read from the ledger), `simulate` and `ranker` (a re-rank in process), `replay` and `simulation` (the run replayed on a model), `judge`, `score`, `method`, `change`, `defaults`, `models` (the agent, the tool stand-in and the judge, with their budgets), `page-model` and `view` (the eval page), `job` and `register` (`simulate_fix_eval`, run by the worker), `gate` (`evalGate`), `seams`. With no `ANTHROPIC_API_KEY` there is no model: a re-rank fix still simulates, a fix that needs replay says no model is configured, and nothing calls out; `EVAL_GATE_MOCK_MODEL=1` gives deterministic stand-ins outside production |
| `fix-drafts/` | the drafted text of a rewrite or tell-apart fix, so the eval gate can simulate it: `schema` (`fix_drafts`), `store` (the newest draft, the reservation, the spend), `resolve` (the change a fix makes, queuing a draft), `model` (Claude Sonnet, or the local stand-in), `job` and `register` (`draft_fix`, run by the worker; fills the eval gate's seams). Behind `evalGate`; with no `ANTHROPIC_API_KEY` nothing is queued and nothing calls out; `EVAL_GATE_MOCK_MODEL=1` drafts with a stand-in outside production |
| `alerts/` | a project's alert rules over the metric catalog, their state and history, and the step that evaluates them. See its README |
| [`repositories/`](repositories/README.md) | a project's linked GitHub repositories and the commits that make its versions (`project_repositories`, `repository_commits`), the webhook delivery (`POST /api/v1/github/webhook`), and `selection/`, the first rule for which evals, rows and traces a change touches, with the decision engine for files it cannot map. Behind the `githubRepositories` flag, a draft (RTL-408). See its README |
| `slack/` | an organization's Slack app, its OAuth install and its workspace's channels, for the alerts. See its README |
| `scorers/` | a project's own scorers (check or judge), their results per trace, and the sweep that writes them. See its README |
| `task-scorers/` | a task's scorers and its live score: the pure core the eval gate also grades a run with (`engine` (`scoreRun`), `outcome`, `replay`, `defaults`, `labels`, `format`, `types`), and the task loop's first half: `schema` (`task_scorers`, `task_scores_daily`), `store` (a task's scorers, its daily scores), `actions` (a person's scorer edits), `job` and `register` (`score_tasks`, queued after a completed signal run through `computeSeams.enqueueTaskScores`), `judge` (the live criteria judge on a daily sample, under the one daily budget). Behind `evalGate`; with no `ANTHROPIC_API_KEY` the judge is skipped and nothing calls out, the deterministic scorers still run |
| `task-evals/` | a task's eval set, built from its past runs: `schema` (`task_eval_sets`, `task_eval_cases`, `task_eval_runs`, `task_test_drafts`), `selection` (which runs, and why), `store` (`refreshTaskEvalSet`, a set rebuilt under its row lock, pins, edits and exclusions kept), `view`, `actions` (a person's case edits), `test-proposal`, `job` and `register` (`refresh_task_eval_set`: queued after live scoring for sets a week old, or on request, coalesced per task; `simulate_task_eval`: one queued simulation of a fix on a task's set, or a post-ship measure, one live run per fix, task and kind), `simulation` (`runTaskSimulation`: one run per task of the fix, its change frozen with the cases and scorers; the reservation under the daily budget), `simulation-job` (the run replayed or re-ranked and scored before and after, per scorer, with a verdict), `simulation-view`, `simulation-page` and `simulation-actions` (the simulations page: a run's state, stale after an edit, and a person's edits), `post-ship` (after a fix ships, the task's live runs measured for up to 7 days or 20 runs, and a verdict), `ship` (the shipment record: with the gate on, marked live and its tasks queued for measuring in one transaction), `spend` (the task loop's share of the daily budget). `run-to-test` and `draft-action` (a past run drafted into a test by a small model, reserved under the daily budget, `task_test_drafts`). Behind `evalGate`; with no `ANTHROPIC_API_KEY` a simulation reserves nothing and scores deterministically, with no replay or judge, and run-to-test says no model is configured; nothing calls out |
| `freshness/` | where a page's analysis stands: `sections` (the jobs behind each page), `load` (the newest done job, the pending count and the edition's running import, `composition.runningImport`, for the "Importing history" line; null without an edition or when it throws), `page` (the server's first read), `model` (the poll pacing and the wording) |
| `intents/` | the Intents pages: the topic list and detail (`topics-*`), an intent's breakdown and asks tree (`breakdown*`, `asks-tree`), `hrefs` |
| `intents/map/` | the Map and Flows: membership, placement, geometry, names, outcomes, the tool network and globe, `queries` |
| `agent-chat/` | the Agent page's chat as plain data (`turns.ts`): `chatItems` folds the agent's messages between two people's messages into one turn (one tool group with its count and failed calls, then the answer; the words between calls are narration (`notes`) and fold with the tools, and the answer is the text after the last call; acknowledgements hidden), `elapsedLabel` (the Thinking row) and `orderThreads` (the threads of waiting cards first) `keys.ts` (`sendTarget`: Enter works here, Cmd+Enter asks in the background) and `examples.ts` (`pageExamples`: three short examples per page, marked when the agent acts on the page). |
| `agent-widget/` | the floating agent's states as plain data (`machine.ts`): closed, cards, composer, expanded; the background asks and the card that arrived; `isToggleKey` (Cmd+E on macOS, Ctrl+E elsewhere), `ownsShortcut` (a page's text field keeps its keys) and `askStatus` (a run's latest step in a few words) |
| `home/` | the Overview: `focused-load` (RTL-112; the widgets: metrics, topology, Health score, Needs attention, and Alerts, whose rows are `alerting`; `tracesSeen`, the reason without a score, the state of an empty Needs attention and the count of alert rules say why a widget is empty. A widget the person removed reads nothing, a read two widgets share runs once, and the context is read only when its Panel is open), `overview-reads` (every read, one function each), `load` (the rules that turn reads into the numbers and Needs attention), `glance` and `glance-queries` (intents, tasks and fixes as Needs attention reads them), `attention` (what needs a look now, from the issues, fixes, intents and context; Agent health's issues only once `health/unlock` opens it, its progress line in their place before), `overview-model` (the window, change figures and context split as plain data), `needs-you` (the shape of the agent's cards) and `card-buttons` (`cardFace`: a card's decision badge and its buttons Accept, Ok, Dismiss and Not now from its kind, state and actions) and `queries` (`getProjectHomeEntityCounts`: the skill and experiment counts the MCP project overview opens with) |
| `overview-layout/` | where each person put the Overview's widgets and which ones they removed, per project: the pure layout, its store and the actions that the web and MCP share. Its README has the rules |
| `traces/` | the turn page of Traces, where an Agent health example's "Open in Traces" lands: `turn-detail` (one turn's calls in ledger order, the live query and error text read by event id, a trace link only where Traces holds the trace, the session's neighbouring turns), `turn-detail-linked` (an SDK run's linked OpenTelemetry model calls), `turn-linked` (the linked text, pure) |
| `session-replay/` | one session step by step, read-only: `timeline` (turns, model calls, searches and tool calls in order, with coverage), `load` (its reads), `composition` (what the context held at each model call), `annotations` and `annotations-load` (why each tool choice was good or bad), `view` (rows, decision chips, the page link). What-if, a step forked with one change and sampled before and after: `variant` (the change), `fork` (the engine, over the eval gate's replay), `runs` (`requestWhatIf` under the daily budget, the content opt-in, `pruneWhatIfRuns`), `job` and `register` (`what_if_step`, run by the worker, and the drain's `what_if_prune`, which runs with retention off so a timed-out run frees its hold), `spend` (its share of the budget), `schema` (`session_replay_runs`, `session_replay_settings`), `what-if` (the panel's reads and the submit, read-back and add-to-eval-set behind its server actions, `app/(console)/(session-replay)/session-replay-actions.ts`) and `settings` (the content opt-in and the step texts it lets the page show). On for every deployment (upstream retired its flag in #417); the What-if panel is on the session page and the content opt-in in Settings › General. With no `ANTHROPIC_API_KEY` a replay run fails with no model and nothing calls out; without the content opt-in (off unless set) a run re-ranks and calls no model |
| `session-chat/` | the session replay as a chat: `model` (per turn the ask, the work line and the reply, plus the time-scaled track), `load` (its reads), `text` (a model call's ask and reply from its stored payload), `playback` (the playhead, "Next problem", zoom), `peek` (the side panel's `?peek=` id and the page's three views), `inspect` and `inspect-load` (one model call's context in sections, read only with the content opt-in), `turn-traces` (the runs behind each turn, for the Trace view), `actions` (the inspector's one server action), `panel-route` and `panel-client` (the Sessions side panel's chat and the inspector's text as GET routes, `/api/projects/<id>/sessions/<id>/chat` and `/session-steps`, so a read-only support session can read them: it refuses Server Actions) |
| [`dashboards/`](dashboards/README.md) | custom dashboards: the `dashboards` table (migration 0047), the widget rules over `synthesis/metrics`, and the changes a person makes. The pages are `app/(console)/project/<id>/dashboards` |
| `ask/` | Ask in words: RQL widgets drafted from a person's words. `domain.ts` builds the request (the RQL catalog, indexed property names, widget titles and RQL, earlier asks, the words; never a trace row or a property value; the earlier asks are those of the person who asks and those a person kept, so an ask of one member that nobody kept is not in another member's request) and checks the answer with the RQL compiler and the chart rule, with one repair round: a line or a bar has one number column, and one that keeps more after the repair round becomes a table. A title of the answer is plain text of one line (no control or direction character, at most 80 characters), and a refused widget keeps at most the longest RQL text, a short chart name and a short reason. The answer may name a range the dashboard page offers (7d to 12m): a built dashboard saves it as its range. `draft.ts` runs it through the model port (`model.ts`: Claude Haiku, feature `ask_draft_widgets`; none with no key: `not_set_up`). `store.ts` keeps each ask in `ask_requests` (migration 0066) with its draft and outcome (kept, edited, discarded), and its model, USD, input and output tokens and repair rounds (migration 0068), and holds the limits of `limits.ts`. A draft saves no widget. `suggest.ts` makes the candidate prompts from the project's context (pure; the dashboard templates whose data the project has are candidates too, and a dashboard made from a template counts as a kept ask in the template's words), and `suggest-pick.ts` lets the decision model pick up to 4 of them, with the fixed order when there is no engine, on an error, or while a slow engine answers. `outcome.ts` is the dialogs' rule for kept, edited or discarded, and `build.ts` turns the good widgets of a dashboard draft into a document that the import action makes in one write, with no confirm step (decision `ask-no-confirm`). The ask keeps the dashboard and its widget ids (migration 0067); `followDashboardChange`, called by the dashboard actions' `afterChange`, makes it edited when one of those widgets changes or goes, and discarded when the dashboard is deleted. The dialogs are `components/console/dashboards/NewWidgetDialog.tsx` and `CreateDashboardDialog.tsx`, through `app/(console)/project/<id>/dashboards/ask-actions.ts` |
| `agents/` | the Agents read model (RC-775, RC-776): `domain` (agent rows, handoffs, overrides applied at read time, the handoff network), `ports/store` and `adapters/drizzle-store` (the list, one agent, the handoffs, the override write under a per-project lock), `overrides-api` (`PUT /api/projects/<id>/agents/overrides`: an admin renames, hides or merges an agent; a support session cannot), `paths`, `schema` (`agent_overrides`, migration 0043). The pages are `app/(console)/project/<id>/agents`; the rail's check is `project-entities/nav.ts` |
| `mcp-servers/` | the MCP servers read model (RC-777): `queries` (one row per server and side, one server's tools and calling agents), `paths`. The pages are `app/(console)/project/<id>/mcp`; the rail's check is `project-entities/nav.ts` |
| `project-entities/` | `flag.ts` (owned): the Agents and MCP servers switch, `agentsPages` through `featureEnabled`, off by default; it gates the MCP tools `list_agents`, `get_agent`, `list_mcp_servers`, `get_mcp_server` and the override write. The Traces Agent and MCP server filters stay on for everyone. `nav.ts`: the organizations whose rail shows Agents and MCP servers under Traces (whenever the flag is on). For the pages in the approved RP-25 design (RP-28): `agents-model.ts` (the tree by handoff, the sort that flattens it, the error pill above 10%, the tools by MCP server, the handoff map's left-to-right layout), `mcp-model.ts` (status: failing at 50% errors, degraded at 5%; the default order; when "Seen from" shows; `n = X` under 20 calls) and `queries.ts` (runs and calls per day, tools with their MCP server, each server's tools, agents and last error, a server's p50, top error per tool and recent errors; the error text is the span's `error.type`). `topology.ts` (RTL-110): the agents, the MCP servers, the handoffs and the calls between them as one graph, 12 agents and 8 servers at most, the rest as a count; `topology-layout.ts` (RTL-111): its left-to-right map |

## Seams

Readings the pages depend on are read through seams: objects declared here, empty, that a
later module fills (the pattern of `computeSeams` in `readings/trace-signals`): a module's
`register.ts`, or, when the reading is lower than the view, a filler here that the page's
queries import for its side effect. With a seam empty the page renders as upstream minus the
part named below.

| Seam | Filled by | Empty means |
|---|---|---|
| `fixes/seams.ts` `fixSeams.loadDrafts`, `.loadDraftWindows`, `.priceOf`, `.loadRewrites`, `.loadOverrideAdoption` | filled: the tool crafter's drafts (each with its gain: the calls, tokens, cost and waiting it saves), the days of runs each crafter run measured and the round-trip price by `fixes/craft-drafts.ts` (upstream's `craftSeed` over `synthesis/tool-crafter`), which `fixes/load.ts` imports for its side effect; match quality's description rewrites and, in a read of its own, the override adoption by `quality/fix-rewrites.ts`. `fixes/load.ts` runs each in its own resilient read, so a failed window or adoption read costs a rate or a caveat, never the drafts or the rewrites | Fixes lists the issue and intent sources only; `rewritesOn` is false, nothing can be applied or dismissed, no per-run cost |
| `fixes/seams.ts` `fixSeams.recordShipment` | filled: `task-evals/ship.ts` (upstream's gate-on branch of `createFixShipment`), loaded by the task-evals registration, the MCP loop tools and the simulations page: with `evalGate` on, the shipment is marked live and its tasks queued for measuring, in one transaction; `createFixShipment`'s `deps` (upstream's) reach it | `createFixShipment` inserts one `fix_shipments` row; `fix_shipment_tasks` stays empty |
| `eval-gate/seams.ts` `evalGateSeams.resolveChange` | filled: fix drafts' `resolveFixChange` by `fix-drafts/register.ts`, which `eval-gate/service.ts` and `page-model.ts` import for its side effect: a ready draft's change, or a queued draft ("being prepared"), or, with no model key, a refusal that says so | the gate simulates the change the fix itself carries; a rewrite with no ready text is refused as nothing to simulate |
| `eval-gate/seams.ts` `evalGateSeams.spendSince` | fix drafts (filled by `fix-drafts/register.ts`), What-if (`session-replay/spend.ts`, loaded by its `register.ts` and `runs.ts`) and the task loop (`task-evals/spend.ts`, loaded by both task-loop registrations, `task-scorers/judge.ts` and `task-evals/simulation.ts`: the live judge's daily spend, task simulations and post-ship measures (running ones at what they hold), and drafted tests (held reservations too)): what each spent on models, so they share the one daily budget | the daily budget counts the eval gate's own runs |
| `tasks/seams.ts` `tasksSeams.loadDrafts` | filled: the tool crafter's pending drafts by `fixes/craft-drafts.ts` (upstream's `fixSources`), loaded with `fixes/load.ts`, which `tasks/page-model.ts` imports | a task's page shows no drafted fix |
| `intents/map/seams.ts` `mapSeams.loadToolSteps` | the tool explorer: `intents/map/tool-steps.ts` reads the latest completed run's turn-scope `next` edges (`readings/tool-explorer/queries.ts#listTransitions`) and `map/queries.ts` imports it | the Map draws no "came next" arrows between tools |

`health/imports-types.ts` types the import states (`importing`, `held`, `imported_no_tools`)
that `page-state` keeps reachable only through `imports`, which the pages pass as `null`: the
importer is not part of this edition.

## Owned files

These differ from their `ratel-cloud` origin ("upstream").

- `health/page-model.ts`: limits come from the entitlements port (no plan table); `page-state.ts`
  and `page-state-copy.ts`: the plan a wider window needs, and its name, come from the
  entitlements port's `plans` (none without an edition's plans), and import sources are named by
  the edition; `page-state.test.ts` accordingly; `mock-fixture.ts`: the development fixture with a neutral tenant;
  `imports-types.ts`: new, see above.
- `tasks/tasks-ui.test.ts` and the components `TasksView` and `TaskSections` are copies again: the
  live scores, run-to-test and session replay links they carried land with the task loop.
- `tasks/page-model.ts` and `tasks/queries.ts`: the crafter's reads are `tasksSeams` and
  `fixSeams.priceOf`, filled by `fixes/craft-drafts.ts`; `tasks/page-model.integration.test.ts`
  reads a drafted fix onto its task through them.
- `fixes/build.ts`, `fixes/load.ts`, `fixes/seams.ts`, `fixes/crafter-types.ts` (re-exports of
  the crafter's types under the names the fixes model was written against; quality's rewrite
  rows stay here), `fixes/craft-drafts.ts` (new: the crafter's filler, see Seams, with its
  `craft-drafts.test.ts`), `fixes/test-fixtures.ts`, `fixes/build.test.ts`,
  `fixes/load.integration.test.ts`: drafted changes arrive as `DraftFixInput` through the seam;
  the build's craft cases run on `DraftFixInput` fixtures and the filler's on the crafter's cards.
  Savings are upstream's (#323): `fixes/period.ts`, `fixes/usage.ts` and `fixes/select.ts` are
  copies; the build tells a draft's gain as its effect ("−10k tokens · −$0.40 · −4 s waiting per
  month") and ranks a draft whose replay came out worse last; the load reads each task's usage
  (stored with the task's reading, else live) for the shares in Savings by task.
- `fixes/schema.ts`, `lineage/schema.ts`, `eval-gate/schema.ts`, `fix-drafts/schema.ts`: hand-written partitions of the
  upstream schema hub, column for column, because production already has these tables.
  `fixes/loop-queries.ts`: a shipment is one inserted row, the rest is the `recordShipment` seam
  (with its PGlite test `loop-queries.integration.test.ts`); `createFixShipment` takes upstream's
  `deps` and hands them to the seam. `lineage/lineage.test.ts`: this
  edition has one plan, so only a limit override closes the run behind an insight.
  `eval-gate/gate.ts` reads through `platform/experimental-features.ts`, so
  `RATEL_EXPERIMENTAL_FEATURES` also turns it on in the open-source edition.
- `eval-gate/gate.ts` (one configured switch in place of upstream's per-organization flag, with
  `gate.test.ts`), `models.ts` (calls reported through `platform/model-call`), `store.ts` and
  `service.ts`, `page-model.ts` (the two seams above), `seams.ts`, `register.ts` and
  `no-outbound-without-key.test.ts` (new), and the two integration tests (no plan column; the
  no-key and mock cases with the network cut are at the end of `replay.integration.test.ts`).
- The task loop (`task-scorers/`, `task-evals/`): `schema.ts` (the two partitions, column for
  column) and `register.ts` (new); `task-scorers/job.ts`, `task-evals/store.ts` and their
  integration tests (`job`, `refresh`): the gate is `evalGate`, so the `flagDeps` upstream
  hands its flag service are the configuration the gate reads (`OrganizationFlagDeps` in
  `task-evals/store.ts`), keeping the copied callers unchanged; `task-scorers/judge.ts`: the
  budget lock is `lockOrganizationSpend`, as in `task-evals/simulation.ts` and `post-ship.ts`
  (and `simulation.ts` passes its `flagDeps` to the draft lookup as `config`, which
  `eval-gate/seams.ts` carries); `task-evals/spend.ts` (new: upstream sums the task loop's spend
  inline in `organizationModelSpendSince`), `task-evals/ship.ts` (new: upstream's gate-on
  branch of `createFixShipment`) and `task-evals/no-outbound-without-key.test.ts` (new); the
  `simulation`, `simulation-actions` and `post-ship` integration tests (the env gate; a shipment
  through `./ship`); `task-evals/run-to-test.ts` (the env gate and `lockOrganizationSpend`) and its
  integration test. The top-level Tasks pages own `page.tsx`, `[taskId]/page.tsx`,
  `[taskId]/actions.ts`, `simulations/context.ts` and `simulations/actions.ts`: the project comes
  from the console scope, and the stage spine and session replay are the env flags.
- `intents/map/queries.ts`: the tool-step read is `mapSeams.loadToolSteps`, filled by
  `intents/map/tool-steps.ts` (new: upstream's `loadToolSteps` body and `TOOL_STEP_READ_LIMIT`,
  with its PGlite test `tool-steps.integration.test.ts`); `intents/hrefs.ts`:
  `capabilityCatalogHref` on its own (the rest of upstream's file is the adaptive-ranking page
  view).
- `home/queries.ts`: the home-recap partition of upstream's queries hub (`getProjectHomeEntityCounts`),
  with its PGlite test `home/queries.integration.test.ts`; `home/load.ts`: no feature-flag gate
  (Agent health is always on, so its read runs with the rest), and the issue anchor spelled
  inline, since `lib/` never imports the UI.
- `session-replay/load.test.ts` and `annotations-load.test.ts`: the organization fixture has no
  plan column. `settings.test.ts` and `what-if.test.ts` likewise. The server actions (`actions.ts` upstream) live in the app layer as
  `app/(console)/(session-replay)/session-replay-actions.ts`, because they bind the task eval
  action, which `lib/` may not import; a rewrite rule points the copied components there.
- `session-chat/actions.ts`, `panel-route-deps.ts`: the project scope takes the project id only.
  The rest of `session-chat/` is a copy.
- The eval gate keeps its own pages. Upstream replaced the task Simulations pages and the task
  page's Evals section with its Evals area (eval suites, runs, scorers), which is not part of
  this port. So `eval-gate/store.ts` sums no Evals run spend, and the task pages, the Fixes list,
  the MCP task tools and the task-loop seed keep their links to the Simulations pages. The
  helpers upstream added for Evals in `eval-gate/` (`replay.ts`, `types.ts`, `gate.ts` `GateDb`,
  the person model in `models.ts`) are taken, so the eval gate's code stays upstream's.
- `session-replay/runs.ts`
  takes the budget lock as an advisory lock on the organization id (the edition owns
  `organizations`) and loads `spend.ts`. `spend.ts` (upstream's What-if term of
  `organizationModelSpendSince`), `register.ts` and `schema.ts` are this module's parts of
  upstream hubs. `runs.test.ts` reads this repository's migration; `runs.integration.test.ts`
  has no plan column and an env flag. `no-outbound-without-key.test.ts` is new.
- Tests whose fixtures named a confidential word, copied with a neutral tenant:
  `health/flow-journey-layout.test.ts`, `intents/topics-view.test.ts`, `intents/map/{classify,
  flow,map-model,tool-globe}.test.ts` and `intents/map/tool-network-fixture.ts`.

The render tests of the Intents pages sit here too (`intents/intents-ui.test.ts`, owned without
the adaptive-ranking cases, and `intents/map/{intent-map,tool-network}-ui.test.ts`).

Not here, with a `$why` in the map: the public share links and the v1 Summary components they
alone use, the health importer, the Boost panel (adaptive ranking), and the render tests, which
import components and land with the pages (`traces/turn-detail.test.ts` is upstream's file as
is, half model and half render, so it stays beside its model).

Fix leads point at `/improvement/fixes` and `/quality/descriptions`, as upstream does.

`adaptive-ranking/` holds the Adaptive ranking page's read models and the Boost reads.

`quality/` holds the Quality pages' read models. `quality/fix-rewrites.ts` fills
`fixSeams.loadRewrites` and `fixSeams.loadOverrideAdoption` when `fixes/load.ts` loads it. `quality/report-href.ts` (owned, new) is
the link to the printable Quality report, the sibling of `health/report-href.ts`; the
calibration detail offers it, where upstream reaches the report from its admin console.
The printable report is a member's: the project comes from the console scope.

`calibration/` holds the render tests of the calibration pages' components (the comparison
browser, rows, census tiles, ranking diff, arm mix, and the generic experiment detail's
conversion and lifecycle panels); the components live in `components/console/calibration` and
the read models are `synthesis/experiments` and `synthesis/traces`. Owned: `ranking-ui.test.ts`
(the trace calibration card case is left out; the Traces pages here do not carry that card).

`fix-drafts/model.ts` gets its model from the model kit (`lib/readings/models`, ADR-0018), but
`fix-drafts/job.ts` reserves a draft's budget only for a priced `claude-sonnet-*` model: on any
other model (another vendor's, or Claude behind a gateway id such as `anthropic/claude-sonnet-5.5`)
the draft is `budget_refused` and no call is made. The eval gate's models run on whichever vendor
the deployment names:
`eval-gate/models.ts` holds the interfaces and the Claude code, `eval-gate/models-neutral.ts` the
same on any other vendor.
