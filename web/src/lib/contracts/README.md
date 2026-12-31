# `lib/contracts` (L0)

The ports: every capability that differs between the open-source and the Cloud edition is a type
declared here and implemented twice, in `lib/adapters/oss` and in the private checkout at
`ee/src`. The core reads ports only through `lib/composition/ports.ts`. This folder imports
nothing from the application.

`composition.ts` declares `CompositionPorts`, the full set a composition must supply; the private
side annotates against it, so the two shapes cannot drift. Its optional `productName` is how the
edition names the product in copy (`full` for the MCP server, `short` for the service in a
sentence); without it the copy keeps its neutral words.

`query.ts` is the query object: the one JSON contract of dashboards, alerts and MCP (a version, a kind
and what that kind asks; never the time window), with `parseQuery` and the `MEASURES` vocabulary.
Kind `sql` is RQL text (`text`, at most `MAX_SQL_TEXT` characters) with the RQL version it was
written in (`rqlVersion`, a whole number from 1); `synthesis/rql` checks the version and runs it.
A trace filter has `properties`: indexed trace properties by name, any of the values of
each name, at most 20 names (`MAX_FILTER_PROPERTIES`) of 100 characters. It also has
`withoutProperties` (names the trace has no value of), `users`, `sessions` and `tasks`.
A flow, a step flow, a funnel and a geography query take `groupBy`: `task`, `user`,
`session` or `{ "property": "<name>" }`, and `groupLimit` (1 to 12, 6 by default), one small chart
per value; `isGrouped` tells them apart. Their filter takes `without` (`user`, `session`, `task`:
the trace has none), the group of no value; a metric refuses it. A metric groups by
`{ "property": "<name>" }` on a measure a trace filter applies to, and by the dimensions `user`,
`session` and `task` (`task` on the measures of traces and of scores). `trace-properties.ts` holds the limits and `COLUMN_PROPERTIES`: user, session,
environment, model and service are columns of every trace, so a filter or a group-by refuses them
as properties and names the built-in field. A property name is never `__proto__`, `constructor` or
`prototype`: a filter or a group-by that names one is refused. A schema leaves the key `__proto__`
out of what it gives, so `parseQuery` refuses JSON that has it at any depth before it parses
(`reservedKeyProblem` in `json-text.ts`); MCP's dispatch and the dashboard's filters and import do
the same. `PROPERTY_NAME_PATTERN` is what a
name ingest records is made of (letters, digits, `_`, `.`, `-`). `queryProperties` gives the names a query reads;
`runQuery` refuses one that is not indexed.
`check.ts` is what a check reads and how it compares, for check scorers, funnel steps and evals. `views/dashboards/json-schemas.ts` derives the JSON Schemas under
`docs/schemas`.

`request-read.ts` is `requestRead()`, the mark of a request-time read (Next's `connection()`): the
open-source session and the database gate (`platform/db/request.ts`) wait on it, so under Cache
Components nothing they answer is prerendered into the build. Outside Next (a unit test, a script)
it resolves at once; every other refusal Next raises still throws.

`next-control-flow.ts` is `controlFlowDigest()`: the digest of an error that Next throws as control
flow (`redirect()`, `notFound()`, the end of a prerender), the same set as Next's `unstable_rethrow`.
The span helpers (`timing-spans.ts`, `feature-spans.ts`) record it as the span's outcome, never as an
error. It does not import Next; its test holds the digests against Next's own errors.

`agent-setup-prompt.ts` is the prompt a person copies into their coding agent to set Ratel up from
nothing (`agentSetupPrompt`): `ratel connect`, the MCP server added with the client's own command
(a restart when the client does not load it at once), then `onboarding_status`. The Cloud edition
shows it on its signed-out landing.

`release-version.ts` reads the release a `service.version` names (`versionOf`,
`releaseVersionOf`): `0.6.2+mac.3.12.0` is `3.12.0`. The trace filters show it on a chip, and
`views/repositories/links/release-tags.ts` matches it to a repository tag.

`feature-flags.ts` names the core's switches by semantic key (`CORE_FLAGS`:
`rankingCatalogDrift`, `mcpApps`, `piiRedaction`, `evals`,
`sentimentAnalysis`, `hallucinationDetection`, `unifiedRunStatus`,
`agentConnect`, `sessionIssues`, `sessionIssueModel`, `fixRequests`, `alertInvestigation`,
`cardDeck`) and the
optional
`featureFlags` port. The deployment's configuration (`web/src/config.ts`, `flags.<key>`) may
force each one on or off; only that file knows the environment variable of each. Without the port
each switch is its configured value for the deployment. Unset, it is off, except in the
open-source edition: there `OSS_DEFAULT_ON` (`feature-flags.ts`) is on, `experimentalFeatures` turns
on the rest, and `OSS_OPT_IN` stays off until its own `FF_*` is set. A value of 0 always wins. With it, the edition decides each switch per organization,
project and person; a forced value still comes first, and a failed read is off. The core reads switches through `featureEnabled` (`lib/platform/experimental-features.ts`),
and `get_flag_status` reports what it returns. How to add or remove a switch: [Feature flags in AGENTS.md](../../../../AGENTS.md#feature-flags).

`entitlements.ts` is what an organization may have and use (`maxIndexedPropertiesPerProject`, optional: the trace properties of its own a project may index; absent reads as none, and core adds no cap; `traceHistoryDays`, optional: the days of history that the Traces tabs open, absent or infinite for no limit). Its optional `limitNotice(org, key, { limit, used })` writes what a person is told when a limit is reached, passed or 0: a message and an action (a label and a link) or null. The open-source adapter names the setting to raise; absent, core gives the count and the limit (`indexedLimitMessage`) and names no plan and no setting. Its optional `checkAgentBudget` answers, before each agent model call, whether the caps leave room, or which cap (organization or user) refused and when it resets (ADR-0016), with `unchecked` when the budget could not be read; the open-source adapter always allows, and absent allows. Its optional `plans` is the plan
table of an edition that sells plans: the organization's plan and subscription state
(`summary`), the cheapest plan whose Agent health window reaches a number of days, the cheapest
that shows Agent health in full (optional, named by the locks), and a plan's name. The open-source edition leaves it out, so no plan is named and billing is never self-serve.

`usage-limits.ts` is the one seam for limits and usage: a caller checks a named limit, records what
it used with a reference, or reads a daily budget, and never sees a plan or a price. It holds the
hard limits. `usage-limits.contract.ts` is the test every adapter passes and
`usage-limits.fake.ts` the in-memory adapter for tests. The composition port is optional.
`sandbox-limits.ts` gives the configured limits of the deployment (`SANDBOX_*`), from which an
edition's adapter starts.

`sandbox-version-holds.ts` is the sandbox versions that another module still needs (the version
of a pinned eval baseline or of a running eval experiment), so the snapshot sweep of sandboxes
keeps their snapshots. Evals depend on sandboxes, so the composition root
(`lib/composition/registry.ts`) wires the evals answer into the sandboxes registration.

`eval-judge.ts` is the judge of evals: one yes or no question about a trial, with a reason from a
fixed list. `eval-judge-evidence.ts` makes the text that the judge reads: each tool call has its
share of the space, and a cut text says what is missing, also in the reason. The port supplies the
model and says who pays. `eval-judge.contract.ts` is the test every adapter passes. The composition
port is optional.

`sandbox-builder.ts` is `SandboxBuilderPort`, the builder of a code agent's simulated sandbox, a
Ratel Cloud feature. `build(request, tools)` gets plain data (the agent's facts, the commit, up to
20 redacted traces, the limits in USD and minutes, the tool names, Ratel's API address) and what the
core lends one build: the repository tarball, VMs of the core's sandbox provider (start, write a
file, run a command, delete) and a push key that the core makes and revokes. It answers a status
(`succeeded`, `failed`, `over_budget`, `timed_out`), a log, the spend and a note per tool. The
edition owns its model and its model key. The core keeps the build's states, limits, daily budget,
replay and Slack message. `sandbox-builder.contract.ts` is the test every adapter passes, with the
in-memory tools it lends (`fakeBuildTools`), and `sandbox-builder.fake.ts` is the in-memory adapter.
The composition port is optional: without it simulated sandboxes are off and a simulated build is
refused with `builder_unavailable`.

`cloud-remote/` is the wire contract of the Ratel Cloud remote service (ADR-0015), not a port: the
VMs, builds, simulated calls and account of `/api/cloud/v1` that a self-hosted install calls with a
Ratel Cloud API key. `CLOUD_REMOTE_ENDPOINTS` gives each endpoint's method, path, scope, idempotency
and size limits (`CLOUD_REMOTE_LIMITS`); the errors are a closed list of codes. The valid and invalid
vectors in `cloud-remote/vectors/` pin each schema, and the open-source client and the Cloud routes
run the same files. No field names the service that runs the VMs. Idempotency: Cloud keeps an
`Idempotency-Key` 24 hours, for each organization; the same key and body give the first answer
again (only a 2xx is kept), and the same key with another body, or while the first request still
runs, gets `invalid`. `listVms` and `listSnapshots` give at most 500 items and have no pages in v1.
`cloud-remote/client.ts` is the shape of the client (`RatelCloudClient`: `call`, `upload`,
`download`) and its two errors, so an adapter of L0 takes a client; the client itself is
`lib/platform/ratel-cloud/client.ts`.

`simulator-model.ts` is `SimulatorModelPort`, the model of a simulated tool call with no recorded
match, a Ratel Cloud feature. `answer({tool, args, schema, description, notes, examples})` gives a
result and its usage; `maxUsd` is the most an answer can cost. The core keeps the exact recorded
match, the daily budget and the model-call line. `simulator-model.contract.ts` is the test every
adapter passes, and `simulator-model.fake.ts` is the in-memory adapter. The composition port is
optional: without it the simulate route answers an exact recorded match only, and any other call
with 501 `no_simulator_model`. An answer that the service of the model refused throws an error with a
`refusal` (`budget_exceeded`, `quota_exceeded` or `service_off`), and the route answers with its
own Ratel Cloud code.

`CoreServices` (`composition.ts`) is the other direction: what only the core implements, lent to the
edition once at startup through the optional `connect`. It holds `toolCorpus`
(`tool-corpus.ts`), a project's tools with their searchable text resolved, which Cloud's Tool
Picker ranks, `forgetOrganization`, what an edition calls before it deletes an organization, `forcedFlag`, the value the configuration forces for a core switch (an edition's
own flag reads apply it first, as `featureEnabled` does), and `importedRuns` (`imported-runs.ts`), which stores runs Cloud's Agent health
import read from another product as live ingest does, asks for a reading and queues the import's
job; its optional `registerSourceIds` names the source ids the importer stores runs under, which
the ledger and Agent health treat as imports (any other id is live telemetry). `imported-runs.ts` declares the decoded span structurally, so the edition never imports the
ingest types.

`CoreServices.traceReanalysis` (`trace-reanalysis.ts`) analyzes traces that ingest stored as
`ingested_only`, later, from their stored spans: `reanalyzeTraces(projectId, traceIds)` writes the
ledger rows that ingest writes for an analyzed trace (`ingest/otlp/analysis-rows.ts`) and queues
the turn build. It is idempotent. The edition marks the traces analyzed before it calls it.

The optional `importRunning` port answers whether an import is storing runs for a project right
now, so an Agent health reading made meanwhile is marked early. The optional `runningImport`
names the running import with how many runs it has stored, for Agent health's "Importing
history" freshness line; the signal run asks it only when `importRunning` is absent. The
open-source edition has no importer and leaves both out.

`CoreServices.agentCards` (`agent-cards.ts`) is the cards of a project's agent for a page the
edition owns: `post` makes a card as the Project Agent's own, in a new thread of the agent with one
agent message, no author and no routine run, so its origin line says only when. The project's daily
cap and minimum severity do not hold it back, and a proposal's call is checked against the Project
Agent's toolset as the agent's own cards are. `list` gives the project's shared cards and `expire`
closes an open one. The edition answers for who is asking and keeps that record itself.

`card-preview.ts` is the browser's card preview seam: the core's root layout renders
`CardPreviewSeam`, which installs a loader of `AgentCardPreview`, the Overview's own card in a
preview mode (its buttons drawn and disabled, no link, no network call). An edition's page reads the
loader (`cardPreviewLoader`) to draw a card that is not made yet as a member would see it.

`console-hooks.ts` is the browser's console hooks ([ADR-0039](../../../../docs/adr/0039-console-hooks.md)):
named moments of the console that an edition can answer. The edition installs them from
`EditionUi.ConsoleOverlays` with `installConsoleHooks(hooks)`, which returns the function that removes
them. `beforeCreateProject` (a person asks for a new project) and `beforeOpenHistory` (a person picks a
time range older than `traceHistoryDays`) answer `"continue"` or `"handled"`; `onAgentBudgetReached` (the
agent refused the person's ask because a budget is used) has no answer. The core calls
`runConsoleHook(name, input)`: no hook, an error or no answer in one second is `"continue"`. A hook is
never a permission: the server checks each limit itself. The open-source edition installs none.

`CoreServices.onboarding` (`onboarding.ts`) is project creation for a page the edition owns, such
as Cloud's invitation page: `createFirstProject` takes a name, the organization and the person,
runs the core's own onboarding (name rules, the plan's project cap, the project, its first key,
the product events) and answers with the key once and the send-your-first-trace snippets as data;
`ensureSampleProject` gives an empty organization its sample project. The edition resolves the
session and refuses a support session before it calls either.

The session port's optional `rememberProject` keeps the project a reader just opened, called by
the project layout once the reader may see it. Cloud keeps it on the user row and writes nothing in
a support session; the open-source edition leaves it out and keeps only the last-project cookie.
Its optional `lastProject` reads that pointer back: when the cookie names no project the reader may
see, `/project/_/…` links and the console entry land there, as Cloud's landing does. Without it they
land on the active organization's first project.
Its optional `tourStatus` (`TourStatusStore`) keeps how the signed-in person left the guided tour
with their account: Cloud reads and writes the user row and writes nothing in a support session.
Without it the core keeps the status in a per-browser cookie.
A project or organization page is authorized by the session's `memberships`, so any organization
the reader belongs to opens, whichever is active.

`self-telemetry.ts` holds the names both editions share for Ratel's own model calls as telemetry:
`MODEL_CALL_TRACER` (the tracer whose spans the self-telemetry export selects) and
`selfTelemetryProjectId` (the project those calls are not exported for). The core's model-call seam
and the edition's copy start their spans with it, and `platform/otel/ratel-export.ts` selects them.
`setSpanSubject` says whose text a span holds (ids of organizations and projects, in this process
only, never exported). The text guard of the exports reads it (`platform/otel/text-guard.ts`): an
edition with `TelemetryPort.organizationsWithExportableText` exports the text of the organizations
that it names only, and a span with no subject exports no text there.
`withAgentText` marks work with an agent's words, which can come from any organization of a user: it
exports no text there. `spansWithExportableText` is the decision itself, for the guard and for an
edition's tests.

`timing-spans.ts` is the console's timing marks, shared so the edition marks its own slots the same way: `timed(name, work)`: one span named `name` on the `ratel/perf` tracer around a step of a console page, under the request's span, so server traces show where a page spends its time. Marks: `console.scope` and `console.session` (`getConsoleScope`), `flag.enabled` (each `featureEnabled`, with `flag.key` and `flag.source`), `flag.organizations` (`organizationIdsWithFeature`), `overview.layout`, `overview.agent`, `overview.load`, `dashboard.read`, `dashboard.widgets`, `dashboard.form`, `traces.sessions`, `traces.facets`, `traces.diagnostics`, `health.model`, `health.tasks`, `health.fixes`, `health.state`, `health.task_completion`, `health.hallucination_rate`, `health.root_causes`, `hallucinations.page`; in the edition, `ee.gate.auth`, `ee.gate.launch_access` (the console access gate), `ee.session` (`getSessionContext`), `ee.nav.hidden` (each organization the rail lists) and `ee.platform_admin` (the account menu). A name or a string attribute that is not an identifier is dropped, and a failure records the error's type only. Each mark prints `[perf] <name> <ms> ms` in development, or wherever `logging.perfSpans` (`RATEL_PERF_LOG`) is on. The edition marks its gate, session and billing nav with it.

`registry.ts` is what a module contributes to the background machinery (job handlers, drain
steps) and, from an edition only, `mcpOperations`: MCP tools over data only the edition holds
(Cloud's wallets and API usage). Each names its id, title, description, keywords, scope (project
or organization), loop stage and the core tool it is listed `after`, and its params without
`projectId`; the core adds that, resolves the project and publishes the tool read-only
(`lib/mcp/operations/edition.ts`). Its `execute` gets the project, its organization and the
core's `notFound`. The open-source edition registers none, so its tool list is unchanged.
A registration's optional `liveJobs` names running jobs it knows are alive however long they run
(Cloud's import with a fresh heartbeat); the stale-job reaper spares them.
`session.ts` also has the optional `supportSessionPresent`: whether the request carries a support-session marker at all, valid or not, since a write is refused on the marker alone. And it carries `SUPPORT_BLOCKED_MESSAGE` and `isSupportBlockedError`, the message an edition's refused support-session write throws with, so the core's error page shows it as such instead of reporting a fault.

`telemetry.ts` also carries the core's model calls to an edition that accounts for spend: the
optional `recordModelCall` takes each raw `ModelCallRecord` (ids, a model name, tokens, an outcome;
never a prompt or an answer) with the core's log context, and the edition writes and prices its own
line. The open-source edition leaves it out, and a recorded call only runs.

`mcpOAuth` (`mcp-oauth.ts`) is an optional port, not in the required set: browser sign-in for MCP
clients. The MCP endpoint hands a bearer that is not a project key to `verifyAccessToken`, which
answers with the person and their organizations, or says the token is invalid or belongs to
nobody with an account. Its optional `launchAccess` is the console's allowlist for a person by their provider id; the MCP server asks it for every signed-in caller and refuses without it. The open-source edition has no such port and accepts project keys only.

`apiKeySecrets` (`api-key-secrets.ts`) is an optional port: an edition that keeps project API keys
for a later reveal. The core hands it every key it issues (`store`, after the key's row exists) and
its copy says "reveal it later" when `revealable()`; the reveal itself is on the edition's pages. The
open-source edition has none: keys are stored as hash and prefix only and shown once.

`workspaceName` (`workspace-name.ts`) is an optional port: the onboarding's naming step asks the
person who made a workspace for its name, prefilled from the edition's `proposal`, and the first
project renames it through `rename` (the edition's settings rules). The open-source edition has none:
its organization is named by `RATEL_ORG_NAME`, and the step never asks.

`providerRouting` (`provider-routing.ts`) is an optional port (ADR-0034): the decision vendor and
the Claude backend (`api`, `bedrock` for the EU profiles, `bedrock-us` for the US ones) of one
organization, or `null` for none, and an optional `forPlatform()` for a call with no organization
(null keeps the configuration). `DECISION_VENDOR_NAMES` and `CLAUDE_BACKENDS` are the lists both
sides name. `provider-routing.contract.ts` is what every adapter must do, and
`provider-routing.fake.ts` routes each organization from a table, for tests. The open-source
adapter answers the configuration for every organization.

`claude-bedrock.ts` is not a port: it is where Claude runs on Amazon Bedrock, in the EU or the US.
`CLAUDE_BEDROCK_US_REGION`, `CLAUDE_US_PROFILES` and `claudeUsProfile` are the US side;
`bedrockAreaOf`, `bedrockRegionOf` and `claudeBedrockProfile` pick by geography.
`CLAUDE_BEDROCK_REGION` is the Region that signs the call, `CLAUDE_EU_PROFILES` maps each model id
to its EU inference profile, and `claudeEuProfile` gives the profile of a model id (a dated snapshot
included), or null when it has none. The core's Claude client (`readings/anthropic`) and the
edition's model proxy read the same table, so a model never goes to a global or US profile.

`closedQuestions` (`closed-questions.ts`) is an optional port: an edition's question engine, which
answers closed questions (yes/no, choice) about one piece of content with a probability. The file
holds the request, answer and usage types, the failure (`ClosedQuestionError`, one class on both
sides of the boundary), the request sizing (`estimate*`, `packBatches`) and the port:
`vendor`, `configured()` and `client({ feature, projectId })`. An engine that names its `vendor` is
asked only for an organization with that decision vendor (ADR-0034); one that names none serves every
organization. The outcome reading behind Sentiment analysis (`readings/trace-signals/outcomes`) and
the session issue checks (`views/health/issue-judge`) ask it; the edition's client records each call
through the model-call seam. The open-source edition has none: the questions go to the decision vendor
(`readings/decisions/closed-questions.ts`), and with no vendor configured nothing is asked.

`trace-metering.ts` and `analysis-filter.ts` are optional ports with an open-source default, so
`composition.traceMetering` and `composition.analysisFilter` are always there. The first decides
each trace live ingest receives (`analyzed`, `ingested_only` or `dropped`); a metered organization
is not rejected by the monthly event cap. Its optional `admission` is that organization's door:
`refuseNewTraces` (every new trace would be dropped, so ingest answers 429 instead) and `spanRate`
(spans a minute across its projects, for secret keys); absent or failing, ingest admits
(`ADMIT_ALL`, RAT-2276). The second is the SQL condition that keeps the analysis
queries (the turn build, partial readings, the inferred tool share, match quality's searches) off
a trace that was not analyzed; they apply it through `platform/analysis-filter.ts`. The defaults
meter nothing and filter nothing.

`slackApp` (`slack-app.ts`) is an optional port: the Slack app of an edition that owns one for every
organization, or null while it has none. With it, organization settings show no Slack app fields. The
open-source edition has none: each organization saves its own app.

`EditionUi` (same file) holds the optional UI slots. Two relate to the organization: `OrganizationBillingPage`
fills `/org/<slug>/billing` (a 404 without it), and `hiddenOrganizationNav(slug)` returns the
edition organization-nav paths to hide for that organization. Both are absent in the open-source
edition, which is unchanged. `ProjectGeneralSettings` adds sections at the end of a project's
General settings.

`HealthImports` puts an importer on the Agent health page: `load` reads a project's recent imports
(the page state reads them), `sourceLabel` names each source in the page's copy, and `Importer`
is mounted once (the list under a state block, or only the dialog the page menu opens with
`openHealthImport`). Without it the page offers no import.

`HealthShare` is Agent health's public share link. `load` reads a project's live link and whether
the reader may manage it (null when sharing is not offered to this reader); `Dialog` is mounted once on the page and opens from the page menu
(`openHealthShare`); `resolve` turns a public token into its link, project and organization, and
`recordView` counts a view. The two public pages (`/share/health/<token>` and its `/report`) are
the core's and show the redacted report; without the slot they answer 404 and the page offers no
sharing.

`ConsoleOverlays` is mounted once in the console shell, after its dialogs (Cloud's feedback dialog
and diagnostics menu), and `commandActions` adds entries to the command palette, before the
console's own. An action is plain data (`EditionCommandAction`: id, label, keywords and a window
event name), so it crosses to the client; running it dispatches the event and the overlay answers.
Without them the shell renders as before.

The account menu takes two edition slots: `AccountMenuItems` above the docs and the keyboard
shortcuts, and the optional `AccountMenuEndItems` after them, so an edition can keep Cloud's order
(its profile and feedback first, its tools and sign-out last). Without `AccountMenuEndItems`
nothing follows the shortcuts.

`ProjectPages` fills `/project/<id>/models/<key>` by key, `{ title, description?, Actions?, Page }`;
any other key is a 404. The route draws the header from `title`, `description` and `Actions`, and
`Page`, given the project id, draws only the body. `ProjectPageSkeleton` is the body's skeleton
while such a page loads, so the project Overview's skeleton never flashes first. Its rail entries
come from `composition.projectNav`. The open-source edition has none of them.

The edition's console pages draw only their body: the console page draws the header. So
`OrganizationsPage`, `MembersPage` and `OrganizationBillingPage` are bodies, and the data parts of
their headers are slots of their own: `OrganizationsPageActions`, `MembersPageActions` and
`OrganizationBillingDescription`, each in a small Suspense of the header. The open-source edition has none of them.

`linkPreview` gives the root layout the canonical origin, the words a shared link unfurls into and, optionally, its social card image
(`metadataBase`, OpenGraph, Twitter card); without it they name this deployment (`APP_NAME`,
`BASE_URL`); the root layout reads it per request, after `connection()`. `RootProvider` renders
inside the root layout's request boundary, after `connection()`, so it may read the environment and
the request. `OnboardingArt` replaces the first-run screen's backdrop; without it the core's soft light stays.
Its `Emblem` is optional and the core no longer draws it. `OnboardingCards` and `OnboardingWelcomeFields` are
the components of the onboarding plan (below). `accountNote` is a line under the name and email at
the top of the account menu (Cloud's "Local session (auth bypassed)").

### The onboarding plan

`onboardingPlan` (`onboarding-plan.ts`, ADR-0040) lets an edition change the onboarding. `plan(core)`
takes the plan of the core and returns the one to use, `steps` gives the state and the words of the
edition's steps, `checkWelcome` can refuse the welcome card, and `projectCreated` keeps what its
fields hold. The components act through `useOnboardingCard` (`onboarding-card.ts`): `skip`,
`refresh`, `openHelp`, `closeHelp`, `acted`, `busy`. The contract changes by addition only.

A card in the count, after the first run:

```ts
export const onboardingPlan: OnboardingPlanPort = {
  plan: (core) => ({
    ...core,
    cards: core.cards.flatMap((item) =>
      item.id === "first_run"
        ? [item, { id: "acme.team", places: ["cards"], needsRun: true }]
        : [item],
    ),
  }),
  steps: {
    "acme.team": {
      read: async ({ organization, project }) => ({
        state: (await hasTeam(organization.id)) ? "done" : "todo",
        card: {
          topic: ["Setup", "Team"],
          title: "Invite your team",
          text: "They get the same cards as you.",
          pose: "waving",
          primary: { label: "Invite", href: `/org/${organization.slug}/team` },
        },
      }),
    },
  },
};
```

`hidden` takes a step out of the count. The page before the project asks each counted card too, with
`project: null`, to show the total: a card that needs the project can throw, and is counted then. It
answers `hidden` only when it will not apply to this person. A slow answer holds the page. With more than a link to do, the step gives `Evidence` (a
`SplitCardEvidence`) and `Actions` (the row of buttons) in `ui.OnboardingCards["acme.team"]`, and a
`Provider` when both share state.

A help card is an item with `role: "help"` and `helps: "traces"`; its words have `link`, the text of
the link on the traces card. It always has "Back to setup" in its corner:

```ts
{ id: "acme.help", places: ["cards"], role: "help", helps: "traces" }
// its card: { topic: ["Setup", "Help"], title: "Want a hand?", text: "…", quiet: "No thanks", link: "Get help" }
```

A card that is not in the count is an item with `role: "extra"`. It comes last in the pile while its
step reads `todo`, also after the setup is over. The facts say when:

```ts
{ id: "acme.next", places: ["cards"], role: "extra" }
// its read: async ({ lastShippedFix }) => {
//   const fix = await lastShippedFix(); // { title, shippedAt, measured, result }
//   return fix ? { state: "todo", card: { … } } : { state: "hidden" };
// }
```

A field on the welcome card is a named input in `ui.OnboardingWelcomeFields`:

```tsx
OnboardingWelcomeFields: () => <Input name="role" aria-label="You are" />
// checkWelcome: async ({ values }) => values.role ? { ok: true } : { ok: false, error: "Say who you are." }
// projectCreated: async ({ project, values }) => keep(project.id, values.role)
```

`TelemetryPort` has two optional members for the edition's analytics. `reportRequestError` takes an
uncaught server-side request error with its request (path, method, headers) and route; the headers
are only for tying the error to the edition's own analytics identity and must never be logged.
`shutdown(timeoutMs)` flushes what the edition still buffers when the process stops. Without them
(the open-source edition) nothing is reported or flushed.

`client-analytics.ts` is the browser seam: an edition installs its `ClientAnalytics` (`track`,
`captureException`) with `installClientAnalytics`, and the core's `platform/track-client.ts`
forwards to it. Nothing is installed in the open-source edition, so the browser sends nothing.
It installs with the edition's provider, not before hydration: a root layout crash on a hard load
can happen first and then goes unreported.

`embedding-provider.ts` is the Playground's vectors. A provider that answered but was refused or
unreadable sets `reason` on the error it throws; its optional `noteUnavailable` is told when a
run wanted vectors with no key, so the edition can record the call it skipped.

`models.ts` is not a port: it is what a model is to the platform, whoever serves it (ADR-0018).
`TextModel`, `ChatModel` and `DecisionClient` are implemented once per provider under
`lib/readings/models`, and both editions choose a provider by environment, not by composition.
It lives here so that nothing above it, and nothing in an edition, has to name a vendor's types.
`ingest-queue.ts` is the queue that a worker reads telemetry from (ADR-0010): `publish` and `consume`,
with what a handler answers. It is not part of a composition: the core's driver is in
`lib/ingest/queue/kafka`, and `INGEST_QUEUE=kafka` turns it on. With the writer on
(`INGEST_KAFKA_WRITE=1`), the composition's optional `ingestTopicFor(organizationId)` names an
organization's topic; absent in the open-source edition, where the configured one is used.

`release-version.ts` reads the release a trace's `service.version` names (`versionOf`, `releaseVersionOf`),
pure, so the trace filters (`synthesis`) and the release tags and filters (`views`) read it the same way.
