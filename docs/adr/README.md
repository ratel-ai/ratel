# Architecture decision records

The decisions that shape this repository today. Each record states the current decision. Git
history holds the earlier records and how they changed.

| # | Decision |
|---|---|
| [0001](0001-record-architecture-decisions.md) | Keep a small, current set of ADRs |
| [0002](0002-products-and-repositories.md) | Products and repositories |
| [0003](0003-two-editions-one-application.md) | Two editions, one application: Cloud modules in a private checkout at `ee/src` (Superseded by 0022) |
| [0004](0004-layered-core-and-module-ownership.md) | A layered core, and modules that own their schema |
| [0005](0005-background-worker.md) | Background work runs in a worker process, chosen by `APP_ROLE` |
| [0006](0006-licensing.md) | Licensing: Apache-2.0 for all components, no copyleft |
| [0007](0007-sdk-wire-contracts.md) | The platform serves the SDK's wire contracts |
| [0008](0008-single-ci-gate.md) | One required `ci-gate` check |
| [0009](0009-queued-ingest.md) | Ingest accepts a batch fast and a fair queue persists it |
| [0010](0010-kafka-ingest.md) | A worker stores the telemetry that a gateway put on Kafka, with `INGEST_QUEUE=kafka`; this core writes it too with `INGEST_KAFKA_WRITE=1` |
| [0011](0011-rql-query-language.md) | RQL (Ratel Query Language): a neutral read-only query language, behind two walls (0010 is kept for the model vendors record of PR #442) |
| [0012](0012-trace-properties-storage.md) | Trace properties: key names per project, values in one jsonb column with one shared GIN index |
| [0013](0013-clusters-property-filter.md) | Clusters: filter and split the stored analysis by a trace property through the turn link (Proposed) |
| [0014](0014-editions-ports-and-client-versions.md) | Editions: Cloud-only capabilities behind ports, and client versions on API requests |
| [0015](0015-ratel-cloud-remote-services.md) | A self-hosted install can use Ratel Cloud as a remote service: VMs, builder and simulator with a Ratel Cloud API key |
| [0016](0016-agents-on-the-operations.md) | Agents: a Project Agent and a User Agent that run on the MCP operations, as background jobs |
| [0017](0017-project-profiles.md) | A project is read for what it is: its profile (who we watch, what content exists) (Superseded by 0020; its "Projects stay separate" changed by 0028) |
| [0018](0018-model-vendors.md) | Model calls go through one kit, and a deployment names its vendors (Proposed) |
| [0019](0019-prompts-and-models-in-the-catalog.md) | Prompts and models are catalog items the SDK fetches from `GET /v1/agent-config` |
| [0020](0020-run-steps.md) | Run steps: every project read by the steps its traces show, in place of a project kind |
| [0021](0021-one-tools-hook-and-lifting-the-agent.md) | Tools and evals: each framework package exports `serve(agent, { fakes })` (the eval entry), `withRatel(agent)` (the agent's catalog from production) and `fake(tool, fn)`; the catalog is per agent; the recipe to lift an agent out of its app |
| [0022](0022-edition-folder.md) | An edition is a folder that `RATEL_EDITION_DIR` names: one generic extension point for the build |
| [0023](0023-streamed-not-found.md) | A streamed not-found answers 200 with noindex: no route group, second shell or proxy only for a status |
| [0024](0024-pii-redaction.md) | PII Redaction: rules in the ingest path mask personal data before anything is stored |
| [0025](0025-telemetry-in-clickhouse.md) | Telemetry (spans, logs, trace summaries, scores, trace events and their hits) is stored in ClickHouse, and RQL runs there; with `CLICKHOUSE_ONLY` ClickHouse is the only store of these six tables; Postgres keeps the rest |
| [0026](0026-project-attribute-mappings.md) | A project can name the attribute keys of a concept: its own keys first, then the OpenTelemetry key, then the known framework keys |
| [0027](0027-open-source-login.md) | The open-source console has a built-in login with named accounts, an admin and members |
| [0028](0028-one-project-per-repository.md) | A project is one repository in one environment; its agents and its MCP server are sources inside it (changes 0017's "Projects stay separate") |
| [0029](0029-agent-run-rollup.md) | The agents activity reads a run rollup in ClickHouse, built from the deduplicated spans; the views only mark the trace-days a write changed |
| [0030](0030-prompt-versions-and-proposed-edits.md) | Prompts keep their versions; Ratel proposes prompt edits from failed runs that a person publishes or restores (changes 0019's "no history") |
| [0031](0031-kafka-client-confluent.md) | The Kafka client moves from KafkaJS to `@confluentinc/kafka-javascript`; KafkaJS and `INGEST_KAFKA_CLIENT` are removed after a week in production (changes 0010's client) |
| [0032](0032-alert-incidents.md) | An alert fire opens an incident that its recovery resolves; it follows the rule's `firing`, keeps the condition of its fire, and shows the pinned and related dashboards |
| [0033](0033-alert-investigations.md) | The project agent's event triage run of an alert fire is tied to its incident: the finding (or the triage's reason) is stored on the incident and replied once in the Slack thread of the alert message (behind `alertInvestigation`) |
| [0034](0034-per-organization-provider-routing.md) | Each model call asks one port, with its organization, which decision vendor and which Claude backend serve it; the open-source adapter answers the configuration |
| [0035](0035-hallucination-grounding-rules.md) | Hallucination detection reads what the tools returned, with rules and no model: error words kept at ingest, codes read as words, wrong records, replies that contradict a result and answers the person corrected |
| [0036](0036-silent-causes-share-the-issue-rules.md) | Task completion reads silent failures (spans end OK, the work did not happen) with the same rule as the Agent health issue or hallucination kind each matches; one reader per cause, behind `sessionIssues` |
| [0037](0037-tasks-and-issues-share-one-connection.md) | Each failed or slowed-down task has at most one main issue, so shares add up to 100%; the gain of a fix is a ceiling ("up to") over the union of the tasks; a missing ability is an issue; computed when read, one report for the console and MCP |
| [0038](0038-task-economics.md) | Traffic, successful tasks (friction counts), success rate and the cost per successful task (spend of all priced tasks, failed ones included, ÷ priced successes; null, never $0) live in one pure function and one loader, behind `sentimentAnalysis` |
| [0039](0039-console-hooks.md) | Console hooks: an edition can answer named moments of the console in the browser (a new project, older history, a used agent budget); a hook only fails open, and the server keeps its own check |
| [0040](0040-onboarding-is-a-plan-of-steps.md) | The onboarding is a plan of steps, one welcome card and then setup cards on the Overview, that an edition can reorder, replace and extend; one reading of the setup for the page, the floating agent and MCP; the names of the steps stay |

The SDK decisions (engine, retrieval, bindings, adapters, rankers, releases) belong to
[ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk), where that code lives. 0021 is here
because it fixes the contract between this repository's eval loop and the adapters.
