<!-- Generated from web/src/config.ts by `pnpm --filter @ratel/platform settings:generate`. Do not edit: CI fails when it differs. -->

# Settings reference

Every setting of the Ratel platform (`web/`), from its schema in `web/src/config.ts`. Set each one as an
environment variable (the root `.env` for Docker Compose, `web/.env.local` for development), or in a
JSON file named by `CONFIG_PATH`, by its config key. Precedence: env > file > default. A blank value
reads as unset. An invalid value stops the app at start and names the setting.

The root [`.env.example`](../.env.example) has the settings most installs change, in sections.
**Secret** marks a value that is never logged: keep it out of git.

## Contents

- [Server](#server)
- [Service-to-service routes](#service-to-service-routes)
- [Database](#database)
- [Telemetry store: ClickHouse](#telemetry-store-clickhouse)
- [Secrets](#secrets)
- [Console login](#console-login)
- [Background jobs and data retention](#background-jobs-and-data-retention)
- [Feature flags](#feature-flags)
- [Feature flags, one by one](#feature-flags-one-by-one)
- [Models: Claude](#models-claude)
- [Models: OpenAI](#models-openai)
- [Models: the text and chat vendor](#models-the-text-and-chat-vendor)
- [Models: vendor keys](#models-vendor-keys)
- [Models: the decision vendor](#models-the-decision-vendor)
- [Models: embeddings](#models-embeddings)
- [Models: overrides](#models-overrides)
- [Integrations: Slack](#integrations-slack)
- [Integrations: GitHub repositories](#integrations-github-repositories)
- [Integrations: Ratel Cloud](#integrations-ratel-cloud)
- [Sandboxes](#sandboxes)
- [Agents](#agents)
- [Eval gate](#eval-gate)
- [Ingest and the ingest queue](#ingest-and-the-ingest-queue)
- [Logs](#logs)
- [Telemetry and span retention](#telemetry-and-span-retention)
- [Self-telemetry](#self-telemetry)
- [Match quality (development)](#match-quality-development)
- [Outside config.ts](#outside-configts)
- [Tuning](#tuning)

## Server

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `RATEL_COMPOSITION` | `app.composition` | `oss` | The edition this process composes (`lib/composition/ports.ts`). |
| `APP_NAME` | `app.name` | `Ratel` | The product's name in page titles, link previews and the Slack app manifest. |
| `BASE_URL` | `app.baseUrl` | `http://localhost:3000` | The origin snippets start from (`lib/platform/app-config.ts`). |
| `APP_PUBLIC_URL` | `app.publicUrl` | unset | The canonical public origin (`lib/platform/public-url.ts`); required outside a local environment, except in the open-source edition, where `baseUrl` stands in. |
| `APP_ENV` | `app.environment` | `development` | `development`, `local` or `test` is a local environment: public default secrets and stand-in models are allowed there. Any other value (`production`, `staging`) is deployed. |
| `RATEL_INSECURE_DEFAULTS` | `app.insecureDefaults` | off | `1` lets a deployed open-source install start on the public default secrets (the hash salt, the database password), with a banner in the log (`lib/platform/deployment-config.ts`). Values: `1` for on; anything else is off. |
| `RATEL_ORG_NAME` | `app.organizationName` | unset | The organization's name in the open-source edition, read at every start. |
| `APP_ROLE` | `app.role` | `all` | What this process does: `all` everything; `api` the console and API without background jobs; `worker` the background jobs; `ingest` the ingest routes only; `persist` the ingest queue's writer only. Values: `all`, `api`, `worker`, `ingest`, `persist`. |

## Service-to-service routes

Service-to-service routes (`docs/internal-api.md`). Unset: they answer 404.

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `RATEL_INTERNAL_SECRET` | `internal.secret` | unset | **Secret.** The bearer of the internal routes. |

## Database

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | `database.url` | unset | **Secret.** The Postgres connection URL. Docker Compose sets it for its own database. |
| `DATABASE_SSL` | `database.ssl` | unset | `disable` turns TLS off; unset, TLS except for a localhost URL. |
| `DATABASE_POOL_MAX` | `database.poolMax` | `10` | Connections of each process's pool. |
| `DATABASE_CONNECT_TIMEOUT_MS` | `database.connectTimeoutMs` | `15000` | How long a new connection may take. |
| `DATABASE_IDLE_TIMEOUT_MS` | `database.idleTimeoutMs` | `60000` | How long the pool keeps a connection that nothing uses. 0 keeps it for ever. |
| `DATABASE_QUERY_TIMEOUT_MS` | `database.queryTimeoutMs` | `120000` | How long one query may wait for its answer, on the client side. |
| `DATABASE_READ_TIMEOUT_MS` | `database.readTimeoutMs` | `15000` | The statement timeout of a page's reads. 0 turns the timeout off. |
| `DATABASE_SUPPLEMENTARY_READ_TIMEOUT_MS` | `database.supplementaryReadTimeoutMs` | `5000` | The statement timeout of a page's optional reads, which the page shows without when they are slow. |
| `DATABASE_MIGRATE_ON_BOOT` | `database.migrateOnBoot` | unset | Unset: on for the open-source edition, off for the others. Values: `true`, `1`, `false` or `0`. |
| `MIGRATIONS_DIR` | `database.migrationsDir` | unset | Where the migrations are; the image sets it. |

## Telemetry store: ClickHouse

Where telemetry is stored besides Postgres (ADR-0025).

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `CLICKHOUSE_URL` | `telemetry.clickhouse.url` | unset | **Secret.** The HTTP interface, e.g. `http://localhost:8123`. Required at start. |
| `CLICKHOUSE_USER` | `telemetry.clickhouse.user` | unset | The user the app writes and reads as. |
| `CLICKHOUSE_PASSWORD` | `telemetry.clickhouse.password` | unset | **Secret.** That user's password. |
| `CLICKHOUSE_DATABASE` | `telemetry.clickhouse.database` | `ratel` | The database of the telemetry tables. |
| `CLICKHOUSE_CLUSTER` | `telemetry.clickhouse.cluster` | unset | Set: the tables are `Replicated*` and created `ON CLUSTER` this cluster. |
| `CLICKHOUSE_REQUEST_TIMEOUT_MS` | `telemetry.clickhouse.requestTimeoutMs` | `30000` | How long one request to ClickHouse may take, in milliseconds. |
| `CLICKHOUSE_RQL_USER` | `telemetry.clickhouse.rqlUser` | `ratel_rql` | The login of RQL on ClickHouse: a user that can only read the views of the database `rql`, one project per query (`synthesis/rql/clickhouse/access.ts`). The migration creates it with this password and derives the project key from it. Unset password: every RQL query fails with `rql_unavailable`. |
| `CLICKHOUSE_RQL_PASSWORD` | `telemetry.clickhouse.rqlPassword` | unset | **Secret.** The RQL user's password. RQL needs it: unset, every RQL query fails with `rql_unavailable`. |

## Secrets

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `RATEL_SECRET_KEY` | `secrets.key` | unset | **Secret.** Seals the secrets the app reads back (`lib/platform/secret-box.ts`); unset, none is stored. |

## Console login

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `RATEL_ADMIN_EMAIL` | `login.adminEmail` | unset | The open-source console's first admin, made at boot while the install has no account (ADR-0027). Set it with `RATEL_ADMIN_PASSWORD` for a headless install; unset, the log prints a one-time setup link instead. Ignored once an account exists, and by the Cloud edition. |
| `RATEL_ADMIN_PASSWORD` | `login.adminPassword` | unset | **Secret.** The first admin's password, at least 12 characters; used only with `RATEL_ADMIN_EMAIL`, and only while the install has no account. The installer generates it and prints it once. |
| `RATEL_DEMO_LAUNCH` | `login.demoLaunch` | unset | `1` lets a one-time demo link (`scripts/demo-link.sh`, which `install.sh --demo` runs) sign a browser in as the demo visitor, a member with no password, while every project is a demo (ADR-0027). A new project that is not a demo, or `0`, ends those sessions. The installer sets it for a private install with `--demo` and removes it for a public one. Ignored by the Cloud edition. Values: `1` for on; anything else is off. |
| `RATEL_BOOTSTRAP_API_KEY` | `login.bootstrapApiKey` | unset | **Secret.** An API key you choose, `rtl_` and 32 or more letters, digits, `-` or `_`, for an install with no browser (a CI job, a script). The open-source boot stores its hash once, in the oldest project, or in a new "Default" project; later boots find it and do nothing. Ignored by the Cloud edition. |
| `RATEL_OIDC_ISSUER` | `login.oidc.issuer` | unset | An OpenID Connect provider for the open-source console's sign-in (ADR-0027), for example `https://accounts.google.com`. Set it with the client id and secret, and with the allowed domains or emails. Its redirect URL is `<PUBLIC_URL or BASE_URL>/login/oidc/callback`. |
| `RATEL_OIDC_CLIENT_ID` | `login.oidc.clientId` | unset | The console's client id at the OIDC provider. |
| `RATEL_OIDC_CLIENT_SECRET` | `login.oidc.clientSecret` | unset | **Secret.** The console's client secret at the OIDC provider. |
| `RATEL_OIDC_ALLOWED_DOMAINS` | `login.oidc.allowedDomains` | unset | Email domains whose people may sign in with the provider, comma-separated (`acme.com`). A new person joins as a member; the address must be verified by the provider. |
| `RATEL_OIDC_ALLOWED_EMAILS` | `login.oidc.allowedEmails` | unset | Single email addresses that may sign in with the provider, comma-separated. |
| `RATEL_OIDC_NAME` | `login.oidc.name` | unset | The provider's name on the sign-in button. Unset: "your identity provider". |

## Background jobs and data retention

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `RATEL_CRON` | `jobs.cron` | unset | Unset: in process for the open-source edition, external for the others. Values: `inprocess`, `external`. |
| `CRON_SECRET` | `jobs.cronSecret` | unset | **Secret.** The bearer of `/api/cron/drain`, used only with `cron` = `external` (your own scheduler). |
| `CRON_DRAIN_TIMEOUT_MS` | `jobs.drainTimeoutMs` | `600000` | How long one drain of the job queue may run before the watchdog reports it. |
| `JOBS_RUNNING_PER_PROJECT` | `jobs.runningPerProject` | `1` | Jobs one project may have running at once. 0 turns the cap off. |
| `IMPORTS_RUN_IN_WORKER` | `jobs.importsRunInWorker` | off | Imports run in the worker, not in the request. Set it with `APP_ROLE=api` once a worker runs. Values: `1` for on; anything else is off. |
| `DATA_RETENTION_ENABLED` | `jobs.dataRetention` | unset | `1` deletes spans and logs older than `otel.spanRetentionDays` and `otel.logRetentionDays`, runtime events after 30 days, rejected runtime events after 7 days, and intent-graph history and idle intent clusters after 30 days; `0` keeps them all. Unset: on for a new open-source install, off for one upgraded with data and in the other editions (`lib/jobs/retention.ts`). Raw OTLP bodies follow `ingest.otlpRawRetentionDays` either way. Values: `1` for on; anything else is off. |

## Feature flags

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `RATEL_EXPERIMENTAL_FEATURES` | `experimentalFeatures` | off | Open-source edition only: every flag the flag table of docs/console.md marks experimental on. Never the opt-in one (`evals`); a flag's own value comes first. Values: `true`, `1`, `false` or `0`. |

## Feature flags, one by one

Each core flag: `true` or `false` forces it. Unset, the edition decides (its `featureFlags` port); without one, the open-source default (docs/console.md, "Features and flags"), else off.

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `FF_RANKING_CATALOG_DRIFT` | `flags.rankingCatalogDrift` | unset | Adaptive ranking's catalog drift: a tool is gone only when a published catalog dropped it and it went unused. Values: `true`, `1`, `false` or `0`. |
| `FF_MCP_APPS` | `flags.mcpApps` | unset | MCP Apps: the MCP server lists `show`, which draws Ratel figures as an interactive `ui://` card, for hosts that show views. Values: `true`, `1`, `false` or `0`. |
| `FF_PII_REDACTION` | `flags.piiRedaction` | unset | PII Redaction (ADR-0024): a Privacy tab in a project's Settings, and masking of personal data before it is stored. Values: `true`, `1`, `false` or `0`. |
| `FF_SENTIMENT_ANALYSIS` | `flags.sentimentAnalysis` | unset | Sentiment analysis: its page under Traces, task completion on Agent health, and the outcome reading. Values: `true`, `1`, `false` or `0`. |
| `FF_EVALS` | `flags.evals` | unset | Ratel sandboxes and the evals that run on them. Needs a VM service (`SANDBOX_PROVIDER`). Values: `true`, `1`, `false` or `0`. |
| `FF_HALLUCINATION_DETECTION` | `flags.hallucinationDetection` | unset | Hallucination detection: the Hallucinations page under Agent health and the hallucination rate. Values: `true`, `1`, `false` or `0`. |
| `FF_SESSION_ISSUES` | `flags.sessionIssues` | unset | Session issues: what goes wrong inside sessions, read from stored traces by rules, with fixes that have proof in the traces. Values: `true`, `1`, `false` or `0`. |
| `FF_SESSION_ISSUE_MODEL` | `flags.sessionIssueModel` | unset | A model supports the session issues; its cause shows only after a check on the traces. Needs `sessionIssues` and a model. Values: `true`, `1`, `false` or `0`. |
| `FF_UNIFIED_RUN_STATUS` | `flags.unifiedRunStatus` | unset | One failed-run rule for `list_traces`, `get_run_stats`, the Runs page and Agent health. Values: `true`, `1`, `false` or `0`. |
| `FF_AGENT_CONNECT` | `flags.agentConnect` | unset | `ratel connect`: a coding agent gets a project's ingest key without the key passing through the model. Values: `true`, `1`, `false` or `0`. |
| `FF_FIX_REQUESTS` | `flags.fixRequests` | unset | A fix that needs a person opens one request, with one card linked to the fix. Values: `true`, `1`, `false` or `0`. |
| `FF_ALERT_INVESTIGATION` | `flags.alertInvestigation` | unset | The agent investigates each alert that fires, and writes its finding on the incident and in the alert's Slack thread. Values: `true`, `1`, `false` or `0`. |
| `FF_HARNESS` | `flags.harness` | unset | The Harness optimizer learns prompts and playbooks from a project's traces, and scores them with the evals. Values: `true`, `1`, `false` or `0`. |

## Models: Claude

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `ANTHROPIC_BACKEND` | `anthropic.backend` | unset | `bedrock`, or unset for the API; any other value turns Claude off. |
| `ANTHROPIC_API_KEY` | `anthropic.apiKey` | unset | **Secret.** The Anthropic API key. Unset, and with no other vendor, nothing is sent to a model. |
| `BEDROCK_MODELS_NOT_ENABLED` | `anthropic.bedrockModelsNotEnabled` | unset | Comma-separated Bedrock model ids this account has not enabled. |
| `AWS_BEARER_TOKEN_BEDROCK` | `anthropic.bedrockBearerToken` | unset | **Secret.** A long-term Bedrock key. The AWS SDK reads the variable itself; with `backend` `bedrock` the app reads it only to refuse a Bedrock client, so the calls stay signed by the credential chain (the task role). With `modelVendor.name` `bedrock` it signs the calls. |

## Models: OpenAI

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `OPENAI_API_KEY` | `openai.apiKey` | unset | **Secret.** The OpenAI key: the decision model and the embeddings, unless another vendor is named. |
| `OPENAI_BASE_URL` | `openai.baseUrl` | unset | Another address for OpenAI's API, used with `apiKey`. |
| `OPENAI_EMBEDDING_MODEL` | `openai.embeddingModel` | unset | The embedding model on OpenAI; unset, `text-embedding-3-small`. |
| `OPENAI_DECISIONS_MODEL` | `openai.decisionsModel` | unset | The decision model on OpenAI's Decisions API; unset, the vendor's default. |
| `DECISION_ENGINE` | `openai.decisionEngine` | unset | The private edition's setting for its own calls; the core's is `decisions.vendor`. |

## Models: the text and chat vendor

The vendor of the text and chat models (`lib/readings/models`); unset, Claude as `anthropic` says.

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `MODEL_PROVIDER` | `modelVendor.name` | unset | A vendor's name; a name that is not one turns the models off. |
| `MODEL_BASE_URL` | `modelVendor.baseUrl` | unset | A server's address, or another address for a hosted vendor. |
| `MODEL_API_KEY` | `modelVendor.apiKey` | unset | **Secret.** Ahead of the vendor's own key, and the only one sent to `baseUrl`. |
| `MODEL` | `modelVendor.model` | unset | The model of every feature, once `name` is set; unset, the vendor's own for each. |
| `MODEL_FEATURE_WORKFLOW_LABEL` | `modelVendor.features.workflow_label` | unset | The model of `workflow_label`: Names a workflow found in Agent health |
| `MODEL_FEATURE_INTENT_NAMES` | `modelVendor.features.intent_names` | unset | The model of `intent_names`: Names the intent clusters |
| `MODEL_FEATURE_TOPICS_NAMES` | `modelVendor.features.topics_names` | unset | The model of `topics_names`: Names the topics people ask about |
| `MODEL_FEATURE_MATCH_QUALITY_ANALYST` | `modelVendor.features.match_quality_analyst` | unset | The model of `match_quality_analyst`: Reads a match-quality run and proposes fixes |
| `MODEL_FEATURE_EVAL_GATE_FIX_DRAFT` | `modelVendor.features.eval_gate_fix_draft` | unset | The model of `eval_gate_fix_draft`: Drafts a fix for one finding |
| `MODEL_FEATURE_PROMPT_EDIT_DRAFT` | `modelVendor.features.prompt_edit_draft` | unset | The model of `prompt_edit_draft`: Drafts a minimal edit to a prompt from failed runs that used it |
| `MODEL_FEATURE_EVAL_GATE_REPLAY` | `modelVendor.features.eval_gate_replay` | unset | The model of `eval_gate_replay`: Replays a recorded run with a fix applied |
| `MODEL_FEATURE_EVAL_GATE_WHAT_IF` | `modelVendor.features.eval_gate_what_if` | unset | The model of `eval_gate_what_if`: Replays a session with a What-if change |
| `MODEL_FEATURE_EVAL_GATE_STAND_IN` | `modelVendor.features.eval_gate_stand_in` | unset | The model of `eval_gate_stand_in`: Answers for a tool, and for the person, in a replay |
| `MODEL_FEATURE_MCP_EVAL_AGENT` | `modelVendor.features.mcp_eval_agent` | unset | The model of `mcp_eval_agent`: The reference agent of an eval of an MCP server, at most 10 USD a day for an organization |
| `MODEL_FEATURE_EVAL_GATE_JUDGE` | `modelVendor.features.eval_gate_judge` | unset | The model of `eval_gate_judge`: Judges a replayed run against its criteria |
| `MODEL_FEATURE_EVAL_GATE_TASK_JUDGE` | `modelVendor.features.eval_gate_task_judge` | unset | The model of `eval_gate_task_judge`: Judges a live task run against its criteria |
| `MODEL_FEATURE_EVAL_GATE_TASK_TEST_DRAFT` | `modelVendor.features.eval_gate_task_test_draft` | unset | The model of `eval_gate_task_test_draft`: Drafts a test from a run |
| `MODEL_FEATURE_ALERT_DRAFT` | `modelVendor.features.alert_draft` | unset | The model of `alert_draft`: Drafts an alert from a sentence, on the project agent's model |
| `MODEL_FEATURE_SCORER_DRAFT` | `modelVendor.features.scorer_draft` | unset | The model of `scorer_draft`: Drafts a scorer's criteria from a sentence, on the project agent's model |
| `MODEL_FEATURE_SESSION_ISSUE_JUDGE` | `modelVendor.features.session_issue_judge` | unset | The model of `session_issue_judge`: Reads the sessions of a stored session issue and names its cause and fix |
| `MODEL_FEATURE_HARNESS_GEPA_REFLECT` | `modelVendor.features.harness_gepa_reflect` | unset | The model of `harness_gepa_reflect`: Harness, GEPA: reads scored cases and rewrites the prompt, at most 0.25 USD a call |
| `MODEL_FEATURE_HARNESS_ACE_REFLECT` | `modelVendor.features.harness_ace_reflect` | unset | The model of `harness_ace_reflect`: Harness, ACE: reads runs and writes lessons, at most 0.15 USD a call |
| `MODEL_FEATURE_HARNESS_ACE_CURATE` | `modelVendor.features.harness_ace_curate` | unset | The model of `harness_ace_curate`: Harness, ACE: puts the lessons in the playbook, at most 0.15 USD a call |
| `MODEL_REASONING_MODELS` | `modelVendor.reasoningModels` | unset | Comma-separated id prefixes of a server's models that think. |
| `MODEL_MAX_OUTPUT_TOKENS` | `modelVendor.maxOutputTokens` | unset | The most any call may ask a model to generate. |
| `MODEL_PRICES` | `modelVendor.prices` | unset | Model id to `{ input, output, cachedInput? }`, dollars per million tokens; JSON in the environment. |

## Models: vendor keys

What each vendor of `modelVendor` or `decisions` is reached with, beside `anthropic` and `openai`.

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `TYPESAFE_API_KEY` | `vendors.typesafeApiKey` | unset | **Secret.** The decision vendor `typesafe` (Jev). |
| `SAGE_API_KEY` | `vendors.sageApiKey` | unset | **Secret.** The decision vendor `levanto` (Sage 2.1). |
| `SAGE_BASE_URL` | `vendors.sageBaseUrl` | unset | The address of `levanto`, an http or https one, for Sage in one region; unset, `https://sage.levanto.ai`. `SAGE_API_KEY` is sent there. `decisions.baseUrl` is ahead of it when `decisions.vendor` names `levanto`. |
| `GEMINI_API_KEY` | `vendors.geminiApiKey` | unset | **Secret.** The decision vendor `google` (the Gemini API, not Google Cloud). |
| `OPENROUTER_API_KEY` | `vendors.openrouterApiKey` | unset | **Secret.** The text vendor `openrouter`: one key for many vendors' models, written `vendor/model`. |
| `AI_GATEWAY_API_KEY` | `vendors.aiGatewayApiKey` | unset | **Secret.** The text vendor `vercel` (Vercel AI Gateway): one key for many vendors' models. |
| `GOOGLE_CLOUD_PROJECT` | `vendors.googleCloudProject` | unset | The text vendor `gcp`: the Google Cloud project, with application default credentials. |
| `GOOGLE_CLOUD_LOCATION` | `vendors.googleCloudLocation` | unset | `global`, `us`, `eu` or a region. |
| `AWS_REGION` | `vendors.awsRegion` | unset | The text vendor `bedrock`: the AWS region, with the AWS credential chain. |
| `BEDROCK_PROFILE` | `vendors.bedrockProfile` | unset | `global`, `us`, `eu`, `jp` or `au`; unset, the region's own. |

## Models: the decision vendor

The vendor of the decision model (`lib/readings/decisions`); unset, OpenAI as `openai` says.

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `DECISION_PROVIDER` | `decisions.vendor` | unset | A vendor's name; a name that is not one turns the decisions off. |
| `DECISION_BASE_URL` | `decisions.baseUrl` | unset | The address of a `custom` System One server, or another address for a hosted vendor. |
| `DECISION_API_KEY` | `decisions.apiKey` | unset | **Secret.** Ahead of the vendor's own key, and the only one sent to `baseUrl`. |
| `DECISION_MODEL` | `decisions.model` | unset | Another of the vendor's models; required for `custom`. |
| `DECISION_MIN_CONFIDENCE` | `decisions.minConfidence` | unset | Below it the configured vendor's judge abstains; unset, the model's. |
| `DECISION_MIN_CONFIDENCE_BY_VENDOR` | `decisions.minConfidenceByVendor` | unset | Each vendor's threshold, whichever vendor serves the call (`levanto=0.8,openai=0.8`): ahead of `minConfidence`, which counts for the configured vendor only. |

## Models: embeddings

The embeddings (checked in Settings › Models); unset, OpenAI as `openai` says, else the local hash.

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `EMBEDDING_BASE_URL` | `embeddings.baseUrl` | unset | Any server that speaks `/embeddings`: an http or https address. The OpenAI key is never sent there. It needs `model`, except on `api.openai.com`. |
| `EMBEDDING_API_KEY` | `embeddings.apiKey` | unset | **Secret.** The key of `baseUrl`, if it asks for one. |
| `EMBEDDING_MODEL` | `embeddings.model` | unset | The model: the one `baseUrl` serves (for Ollama, `nomic-embed-text`), required with it. On OpenAI, unset is `text-embedding-3-small`. |

## Models: overrides

Model overrides; unset, each job uses its own default.

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `ANTHROPIC_MODEL` | `models.analyst` | unset | The Claude model of the match-quality analyst. |
| `TRACE_WORKFLOW_LABEL_MODEL` | `models.traceWorkflowLabel` | unset | The Claude model that names workflows. |
| `TOPICS_LABEL_MODEL` | `models.topicsLabel` | unset | The Claude model that names topics. |
| `INTENT_ENGINE_NAME_MODEL` | `models.intentEngineName` | unset | The Claude model that names intents. |
| `AGENTS_CHEAP_MODEL` | `models.agentCheap` | unset | The agents' model for routine steps (`lib/agents/config.ts`). |
| `AGENTS_STRONG_MODEL` | `models.agentStrong` | unset | The agents' model for the steps that need judgment. |

## Integrations: Slack

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `SLACK_URL` | `slack.url` | `https://slack.com` | Where Slack's consent page and API are: another address for GovSlack. |

## Integrations: GitHub repositories

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `GITHUB_WEBHOOK_SECRET` | `github.webhookSecret` | unset | **Secret.** The secret GitHub signs each webhook delivery with (linked repositories). Unset, the webhook route answers 404: nothing from GitHub is read. |
| `GITHUB_APP_ID` | `github.appId` | unset | The Ratel GitHub App's id. With `privateKey`, Ratel mints installation tokens to read a linked repository (`lib/views/repositories/github`). Unset, nothing calls GitHub. |
| `GITHUB_APP_SLUG` | `github.appSlug` | unset | The App's URL name: the install link is `https://github.com/apps/<slug>/installations/new`. |
| `GITHUB_APP_PRIVATE_KEY` | `github.privateKey` | unset | **Secret.** The App's private key (PEM; escaped `\n` are read as new lines). Never logged. |
| `GITHUB_APP_CLIENT_ID` | `github.clientId` | unset | The App's OAuth client. After an install, GitHub sends a code that Ratel trades for the person's installations, so a person links only an installation GitHub reports for them. Unset, the setup refuses every installation. The secret also signs the setup `state`. |
| `GITHUB_APP_CLIENT_SECRET` | `github.clientSecret` | unset | **Secret.** The secret of the App's OAuth client (`clientId`). |

## Integrations: Ratel Cloud

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `RATEL_CLOUD_API_KEY` | `ratelCloud.apiKey` | unset | **Secret.** A Ratel Cloud API key (ADR-0015). With it, this install can run its sandboxes on the VMs of Ratel Cloud (`SANDBOX_PROVIDER=ratel`). Unset, the console sends no request to Ratel Cloud. |
| `RATEL_CLOUD_URL` | `ratelCloud.url` | `https://app.ratel.sh` | The address of Ratel Cloud: https, or http on localhost only. Only its origin is used. |

## Sandboxes

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `SANDBOX_SECRETS_KEY` | `sandboxes.secretsKey` | unset | **Secret.** Seals sandbox secrets: 32 random bytes in base64 (`lib/platform/sealed-secrets.ts`). |
| `SANDBOX_PROVIDER` | `sandboxes.provider` | unset | The VM service: `ratel` (the VMs of Ratel Cloud, with `ratelCloud.apiKey`; refused in the Cloud composition), `boat`, or `local-docker` (the local Docker daemon, for development and proof only: refused in production and in the Cloud composition). Unset: `boat` when its key is set, else `ratel` when the Ratel Cloud key is set. Values: `ratel`, `boat`, `local-docker`. |
| `BOAT_API_KEY` | `sandboxes.boatApiKey` | unset | **Secret.** The API key of the VM service. With none, Sandboxes shows "not configured". Make it with the `evals` preset: Ratel calls `sandbox.create`, `sandbox.read`, `sandbox.delete-own`, `exec`, `file.read`, `file.write`, `snapshot.read`, `snapshot.write` and `network.write`. The `ci` preset lacks `network.write`, and each build fails. |
| `BOAT_API_URL` | `sandboxes.boatApiUrl` | `https://boat.dev/api/v1` | The base URL of the API of the VM service. |
| `BOAT_VM_TYPE` | `sandboxes.boatVmType` | `small` | The machine size of each VM, except one that builds an image from its source (`BOAT_BUILD_VM_TYPE`). Values: `small`, `default`, `large`, `xlarge`. |
| `BOAT_BUILD_VM_TYPE` | `sandboxes.boatBuildVmType` | unset | The machine size of a VM that builds an image from its source (`Build on Ratel`, the image of an MCP server). The VMs that run the image keep `BOAT_VM_TYPE`. Unset: `BOAT_VM_TYPE`, but `default` (4 vCPU, 8 GB) in place of `small`. The disk of `large` or `xlarge` is larger, so an image built there can be too large for a smaller VM that runs it. Values: `small`, `default`, `large`, `xlarge`. |
| `SANDBOX_DEPLOYMENT_ID` | `sandboxes.deploymentId` | unset | The label of each VM this deployment starts. The sweep deletes only VMs with this label, so deployments that share one VM service account do not delete the VMs of each other. Unset: a hash of the public URL, else of the base URL (`sandboxDeploymentId`). |
| `SANDBOX_CALLBACK_URL` | `sandboxes.callbackUrl` | unset | The address at which an instance reaches this deployment; the public URL when unset. |
| `SANDBOX_BUNDLE_DIR` | `sandboxes.bundleDir` | unset | The folder of the pushed bundles; a folder of the system's temporary folder when unset. |
| `SANDBOX_CONCURRENT_INSTANCES` | `sandboxes.limits.sandbox_concurrent_instances` | `50` | Instances one project may run at once. |
| `SANDBOX_RUN_SECONDS` | `sandboxes.limits.sandbox_run_seconds` | `1800` | The longest run of one instance, in seconds. |
| `SANDBOX_RUNS_PER_DAY` | `sandboxes.limits.sandbox_runs_per_day` | `5000` | Runs one project may start per day. |
| `SANDBOX_VERSIONS_PER_DAY` | `sandboxes.limits.sandbox_versions_per_day` | `100` | Sandbox versions one project may push per day. |
| `SANDBOX_BUNDLE_BYTES` | `sandboxes.limits.sandbox_bundle_bytes` | `2147483648` | The largest pushed bundle, in bytes. |
| `SANDBOX_VM_STARTS_PER_DAY` | `sandboxes.limits.sandbox_vm_starts_per_day` | `500` | VM starts of one project per day. |
| `SANDBOX_ORG_VM_STARTS_PER_DAY` | `sandboxes.limits.sandbox_org_vm_starts_per_day` | `100` | VM starts of all projects of one organization per day. |
| `SANDBOX_ACCOUNT_VM_STARTS_PER_MINUTE` | `sandboxes.limits.sandbox_account_vm_starts_per_minute` | `12` | VM starts of this deployment per minute, on the provider account. Raise it to your account's plan. |
| `SANDBOX_ACCOUNT_VM_STARTS_PER_HOUR` | `sandboxes.limits.sandbox_account_vm_starts_per_hour` | `60` | VM starts of this deployment per hour, on the provider account. |
| `SANDBOX_ACCOUNT_VM_STARTS_PER_DAY` | `sandboxes.limits.sandbox_account_vm_starts_per_day` | `200` | VM starts of this deployment per day, on the provider account. |
| `SANDBOX_ORG_SOURCE_BUILDS_PER_DAY` | `sandboxes.limits.sandbox_org_source_builds_per_day` | `50` | Builds from source of all projects of one organization per day. |
| `SANDBOX_VM_IDLE_SECONDS` | `sandboxes.vmIdleSeconds` | `300` | A run VM with no run for this time is deleted. |
| `SANDBOX_KEEP_VERSIONS` | `sandboxes.keepVersions` | `5` | The ready versions of each sandbox that keep their snapshots. The sweep retires each older version that no eval and no run holds, and deletes its snapshot (`snapshot-sweep.ts`). |
| `MCP_EVALS_ON_LOCAL_DOCKER` | `sandboxes.mcpEvalsOnLocalDocker` | off | Lets evals of MCP servers run on `local-docker`, which applies no network policy to a VM: only the gateway of each server container closes its network. For development and proof only. Values: `true`, `1`, `false` or `0`. |

## Agents

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `AGENTS_RUN_BUDGET_USD` | `agents.runBudgetUsd` | `0.5` | What one agent run may spend on model calls, in USD; the run stops with a message before a step that may pass it. When Claude loses the prompt cache early, one step can pass it. |
| `AGENTS_RUN_MAX_STEPS` | `agents.runMaxSteps` | `16` | Model steps one agent run may take. |
| `AGENTS_CARD_DAILY_CAP` | `agents.cardDailyCap` | `20` | New cards one project's agent may open per day; a finding that updates a card is free. |
| `AGENTS_CARD_MIN_SEVERITY` | `agents.cardMinSeverity` | `low` | The lowest severity of a new card; a finding below it opens none. Values: `info`, `low`, `medium`, `high`, `critical`. |

## Eval gate

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `EVAL_GATE_MOCK_MODEL` | `evalGate.mockModel` | off | Local environments only: stand-in models instead of Claude. Values: `1` for on; anything else is off. |
| `EVAL_GATE_REPLAY_MODEL` | `evalGate.replayModel` | unset | The Claude model that replays a run with a fix. |
| `EVAL_GATE_JUDGE_MODEL` | `evalGate.judgeModel` | unset | The Claude model that judges a replayed run. |
| `EVAL_GATE_REPLAY_MODEL_OVERRIDE` | `evalGate.replayModelOverride` | unset | Local environments only. |
| `EVAL_GATE_DRAFT_MODEL` | `evalGate.draftModel` | unset | The Claude model that drafts a fix: a priced `claude-sonnet-*` model. |
| `EVAL_GATE_REPLAY_BUDGET_USD` | `evalGate.replayBudgetUsd` | `1` | What one eval's replays may spend on model calls, in USD. |
| `EVAL_GATE_JUDGE_BUDGET_USD` | `evalGate.judgeBudgetUsd` | `0.1` | What one eval's judged criteria may spend on model calls, in USD. |
| `EVAL_GATE_REPLAY_MAX_STEPS` | `evalGate.replayMaxSteps` | `8` | Model steps one replay may take. |
| `TASK_JUDGE_SAMPLE` | `evalGate.taskJudgeSample` | `20` | The most live task runs judged per day. |
| `TASK_JUDGE_BUDGET_USD` | `evalGate.taskJudgeBudgetUsd` | `0.5` | What judging live task runs may spend per organization and day, in USD. |

## Ingest and the ingest queue

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `INGEST_QUEUE` | `ingest.queue` | `direct` | What the worker stores besides this deployment's own ingest (ADR-0010). `direct`: nothing. `kafka`: the topics that a gateway writes. The routes and their queue (`experimentalQueue`) do not depend on it. Values: `direct`, `kafka`. |
| `INGEST_KAFKA_WRITE` | `ingest.kafka.write` | off | The writer (ADR-0010): the three ingest routes publish each accepted request to Kafka instead of storing it. Its own switch, never implied by `queue` = `kafka`. Needs `brokers` and `writeTopic`; `true`, `1`, `false` or `0`, anything else is refused. Values: `true`, `1`, `false` or `0`. |
| `INGEST_KAFKA_WRITE_TOPIC` | `ingest.kafka.writeTopic` | unset | The writer's topic, for each organization that the edition does not route (`ingestTopicFor`). |
| `INGEST_KAFKA_BROKERS` | `ingest.kafka.brokers` | unset | Comma-separated `host:port`. |
| `INGEST_KAFKA_SECURITY` | `ingest.kafka.security` | `plaintext` | `iam`: Amazon MSK's IAM login over TLS, with the AWS credential chain. Values: `plaintext`, `tls`, `iam`. |
| `INGEST_KAFKA_REGION` | `ingest.kafka.region` | unset | The AWS region of Amazon MSK, for `security` = `iam`. |
| `INGEST_KAFKA_TOPICS` | `ingest.kafka.topics` | unset | The topics that the worker consumes, comma-separated: a list, never a pattern. |
| `INGEST_KAFKA_GROUP_ID` | `ingest.kafka.groupId` | `ratel-ingest` | With `{topic}` here and in `deadLetterTopic`, each topic has a group of its own. |
| `INGEST_KAFKA_DEAD_LETTER_TOPIC` | `ingest.kafka.deadLetterTopic` | `ratel-ingest-dead-letters` | Where a record that cannot be stored goes. |
| `RATEL_PUBLISHABLE_KEY_LIMIT_PER_MINUTE` | `ingest.publishableKeyLimitPerMinute` | `6000` | Ingest requests one publishable (browser) key may send per minute. |
| `RATEL_PUBLISHABLE_SOURCE_LIMIT_PER_MINUTE` | `ingest.publishableSourceLimitPerMinute` | `120` | Ingest requests one address may send per minute with a publishable key. |
| `RATEL_PUBLISHABLE_KEY_ITEMS_PER_MINUTE` | `ingest.publishableKeyItemsPerMinute` | unset | Unset: the request limit times the items one request may carry. |
| `RATEL_PUBLISHABLE_SOURCE_ITEMS_PER_MINUTE` | `ingest.publishableSourceItemsPerMinute` | unset | Items (spans, log records, events) one address may send per minute; unset, as for the key. |
| `OBS_INGEST_SUCCESS_SAMPLE_RATE` | `ingest.successSampleRate` | `100` | The share of accepted ingest requests logged: one in N; 0 or less turns sampling off. |
| `OBS_INGEST_REJECTION_SAMPLE_RATE` | `ingest.rejectionSampleRate` | `100` | The share of refused ingest requests logged: one in N; 0 or less turns sampling off. |
| `OTLP_RAW_DAILY_BYTES` | `ingest.otlpRawDailyBytes` | `1073741824` | Stored raw OTLP bytes one project may add per UTC day; 0 stores nothing. |
| `GEO_DATABASE_PATH` | `ingest.geoDatabasePath` | unset | A DB-IP Lite file (MMDB): resolves IP addresses to a country and a region. Unset, they are not. |
| `OTLP_RAW_RETENTION_DAYS` | `ingest.otlpRawRetentionDays` | `30` | The days raw OTLP bodies are kept; deleted whether or not `jobs.dataRetention` is on. |
| `EXPERIMENTAL_INGEST_QUEUE` | `ingest.experimentalQueue` | off | Queue accepted batches and persist them from workers (RTL-314, `lib/ingest/queue`). Values: `1` for on; anything else is off. |
| `INGEST_PERSIST_PER_PROJECT` | `ingest.persistPerProject` | `1` | Batches one project may have persisting at once, across every process. 0 turns the cap off. |
| `INGEST_PERSIST_CONCURRENCY` | `ingest.persistConcurrency` | `2` | Batches one process persists at once. |
| `INGEST_BATCH_MAX_ATTEMPTS` | `ingest.batchMaxAttempts` | `5` | Tries before a batch is marked failed. |
| `MAX_INDEXED_PROPERTIES_PER_PROJECT` | `ingest.maxIndexedPropertiesPerProject` | `20` | Open-source edition only: the trace properties of its own a project may index (ADR-0012); 0 turns their indexing off. Another edition answers its own number (`contracts/entitlements.ts`). |

## Logs

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `LOG_LEVEL` | `logging.level` | unset | Unset: `debug` in development, else `info`. |
| `RATEL_PERF_LOG` | `logging.perfSpans` | unset | The `[perf]` line of each timing span (`lib/contracts/timing-spans.ts`). Unset: on in development only. Values: `true`, `1`, `false` or `0`. |

## Telemetry and span retention

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `OTEL_SDK_DISABLED` | `otel.sdkDisabled` | off | `true` turns self-telemetry and server traces off. Values: `true`, `1`, `false` or `0`. |
| `OTEL_SERVICE_NAME` | `otel.serviceName` | `ratel-platform` | The service name the platform's own traces and logs carry. |
| `OTEL_TRACES_SAMPLER_ARG` | `otel.tracesSamplerRatio` | `1` | The root sampling ratio, clamped to [0, 1]. |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | `otel.tracesEndpoint` | unset | Self-telemetry: where the platform's own traces go over OTLP/HTTP. Off unless both this and `logsEndpoint` are set. |
| `OTEL_EXPORTER_OTLP_TRACES_HEADERS` | `otel.tracesHeaders` | unset | **Secret.** The collector's credentials for `tracesEndpoint`: `key=value,key=value`. |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | `otel.logsEndpoint` | unset | Self-telemetry: where the platform's own logs go over OTLP/HTTP. |
| `OTEL_EXPORTER_OTLP_LOGS_HEADERS` | `otel.logsHeaders` | unset | **Secret.** The collector's credentials for `logsEndpoint`: `key=value,key=value`. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `otel.serverTraces.endpoint` | unset | Server traces (requests, Postgres queries, outbound calls) go to its `/v1/traces`. Off unless set. |
| `OTEL_EXPORTER_OTLP_HEADERS` | `otel.serverTraces.headers` | unset | **Secret.** The collector's credentials for `endpoint`: `key=value,key=value`. |
| `SERVER_TRACES_RESOURCE_ATTRIBUTES` | `otel.serverTraces.resourceAttributes` | unset | `key=value,…` over the resource of server traces, such as `service.name`. |
| `OTEL_SPAN_RETENTION_DAYS` | `otel.spanRetentionDays` | unset | The days of spans kept once data retention is on. Unset: 90 in the open-source edition, else 30. |
| `OTEL_LOG_RETENTION_DAYS` | `otel.logRetentionDays` | unset | The days of logs that are kept, once `jobs.dataRetention` is on. Unset: the span retention. |

## Self-telemetry

Ratel's own model calls and MCP tool calls as telemetry.

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `RATEL_SELF_TELEMETRY_API_KEY` | `selfTelemetry.apiKey` | unset | **Secret.** A project key: the model calls Ratel pays for go to its project, with their prompts and answers. |
| `RATEL_SELF_TELEMETRY_MCP_API_KEY` | `selfTelemetry.mcpApiKey` | unset | **Secret.** A project key: each call to Ratel's own MCP tools goes to its project. |
| `RATEL_SELF_TELEMETRY_ENDPOINT` | `selfTelemetry.endpoint` | unset | The `/v1/traces` of the Ratel deployment that receives them; no default destination. |
| `RATEL_SELF_TELEMETRY_PROJECT_ID` | `selfTelemetry.projectId` | unset | The project those calls write to, whose own analysis is not exported. |

## Match quality (development)

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `MATCH_QUALITY_MOCK_ANALYST` | `matchQuality.mockAnalyst` | off | Local environments only. Values: `1` for on; anything else is off. |
| `MATCH_QUALITY_MOCK_DELAY_MS` | `matchQuality.mockDelayMs` | `1500` | Capped at 30 s. |

## Outside config.ts

Docker Compose, Next and the collector read these themselves.

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `RATEL_VERSION` |  | the current release | The release Docker Compose runs: a tag of `ratelai/ratel`. Set it to upgrade, then run `docker compose up -d --wait`. |
| `POSTGRES_PASSWORD` |  | `ratel` | **Secret.** The database password. Read only when the database is first created. Letters and digits only: it goes into a connection URL. |
| `RATEL_PORT` |  | `3000` | The host port of the console, bound to 127.0.0.1. Change `BASE_URL` with it. |
| `RATEL_DB_PORT` |  | `5432` | The host port of Postgres, bound to 127.0.0.1. |
| `CLICKHOUSE_VERSION` |  | `25.8-alpine` | The tag of the `clickhouse/clickhouse-server` image that Docker Compose runs. |
| `RATEL_CLICKHOUSE_PORT` |  | `8123` | The host port of ClickHouse, bound to 127.0.0.1. |
| `CONFIG_PATH` |  | unset | A JSON file with the keys of this reference (`{ "database": { "url": "…" } }`). Precedence: env > file > default. |
| `NODE_ENV` |  | `production` in the image | Next's own. `local-docker` sandboxes are refused in production. |
| `GITHUB_APP_FAKE` |  | unset | Local development only: `1` puts an in-memory GitHub behind linked repositories (`docs/github-repositories.md`). Ignored in production. |
| `GITHUB_APP_FAKE_CHECKOUTS` |  | unset | Local development only, with `GITHUB_APP_FAKE=1`: git checkouts of this machine as more repositories, at their last commit (paths, with a comma between). |
| `NEXT_MANUAL_SIG_HANDLE` |  | unset | `true` lets a process finish its work and flush its telemetry on SIGTERM. Docker Compose sets it on the worker. |
| `OTEL_COLLECTOR_VERSION` |  | `0.166.0` | `docker-compose.collector.yml`: the OpenTelemetry Collector image. |
| `OTEL_GRPC_PORT` |  | `4317` | `docker-compose.collector.yml`: the collector's OTLP/gRPC port. |
| `OTEL_HTTP_PORT` |  | `4318` | `docker-compose.collector.yml`: the collector's OTLP/HTTP port. |
| `RATEL_API_KEY` |  | unset | **Secret.** `docker-compose.collector.yml`: the project key the collector sends traces with. |
| `RATEL_ENDPOINT` |  | `http://web:3000` | `docker-compose.collector.yml`: where the collector sends traces. |

## Tuning

The thresholds of the readings. Their defaults are measured on real traces: change one only to
follow a finding, and compare before and after.

### Turns

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `TRACE_TURNS_INFERRED_GAP_MS` | `traceTurns.inferredGapMs` | `90000` |  |
| `TRACE_TURNS_STEP_CAP` | `traceTurns.stepCap` | `40` |  |
| `TRACE_TURNS_DURATION_CAP_MS` | `traceTurns.durationCapMs` | `900000` |  |
| `TRACE_TURNS_IDLE_CLOSE_MS` | `traceTurns.idleCloseMs` | `1800000` |  |
| `TRACE_TURNS_GATEWAY_DEDUPE_MS` | `traceTurns.gatewayDedupeMs` | `2000` |  |
| `TRACE_TURNS_PAIRING_WINDOW_MS` | `traceTurns.pairingWindowMs` | `600000` |  |

### Trace signals

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `TRACE_SIGNALS_HASH_SALT` | `traceSignals.hashSalt` | unset | **Secret.** The salt of every stored query hash; required outside a local environment. |
| `TRACE_SIGNALS_SAME_ASK_JACCARD` | `traceSignals.sameAskJaccard` | `0.5` |  |
| `TRACE_SIGNALS_ASKED_AGAIN_GAP_MS` | `traceSignals.askedAgainGapMs` | `600000` |  |
| `TRACE_SIGNALS_ASKED_AGAIN_TEXT_JACCARD` | `traceSignals.askedAgainTextJaccard` | `0.8` |  |
| `TRACE_SIGNALS_ASKED_AGAIN_MIN_WORDS` | `traceSignals.askedAgainMinWords` | `3` |  |
| `TRACE_SIGNALS_FAN_OUT_GAP_MS` | `traceSignals.fanOutGapMs` | `250` |  |
| `TRACE_SIGNALS_PAIR_TOOL_MIN_TURNS` | `traceSignals.pairToolMinTurns` | `20` |  |
| `TRACE_SIGNALS_MAX_QUERY_HASHES` | `traceSignals.maxQueryHashes` | `20000` |  |
| `TRACE_SIGNALS_WINDOW_DAYS` | `traceSignals.windowDays` | `30` |  |
| `TRACE_SIGNALS_TIME_BUDGET_MS` | `traceSignals.timeBudgetMs` | `360000` |  |
| `TRACE_SIGNALS_MAX_LINK_ROWS` | `traceSignals.maxLinkRows` | `100000` |  |
| `TRACE_SIGNALS_MAX_OTEL_ROWS` | `traceSignals.maxOtelRows` | `1000000` |  |
| `PREREQ_WINDOW_MS` | `traceSignals.prereqWindowMs` | `600000` |  |
| `TRACE_SIGNALS_MAX_WORKFLOW_TURNS` | `traceSignals.maxWorkflowTurns` | `100000` |  |
| `TRACE_SIGNALS_MIN_EXACT_RUNS` | `traceSignals.minExactRuns` | `30` |  |
| `TRACE_SIGNALS_MIN_INFERRED_FOR_MIX` | `traceSignals.minInferredForMix` | `20` |  |
| `TRACE_SIGNALS_MIXED_CAP_SHARE` | `traceSignals.mixedCapShare` | `0.25` |  |
| `TRACE_SIGNALS_FIRST_TRY_MISS_MIN_N` | `traceSignals.floors.first_try_miss.minN` | `10` | A floor of the `first_try_miss` detector. |
| `TRACE_SIGNALS_FIRST_TRY_MISS_MIN_K` | `traceSignals.floors.first_try_miss.minK` | `3` | A floor of the `first_try_miss` detector. |
| `TRACE_SIGNALS_FIRST_TRY_MISS_MIN_LOW` | `traceSignals.floors.first_try_miss.minLow` | `0.15` | A floor of the `first_try_miss` detector. |
| `TRACE_SIGNALS_BURIED_TOOL_MIN_N` | `traceSignals.floors.buried_tool.minN` | `10` | A floor of the `buried_tool` detector. |
| `TRACE_SIGNALS_BURIED_TOOL_MIN_K` | `traceSignals.floors.buried_tool.minK` | `3` | A floor of the `buried_tool` detector. |
| `TRACE_SIGNALS_BURIED_TOOL_MIN_RANK` | `traceSignals.floors.buried_tool.minRank` | `6` | A floor of the `buried_tool` detector. |
| `TRACE_SIGNALS_BURIED_TOOL_MIN_LOW` | `traceSignals.floors.buried_tool.minLow` | `0.3` | A floor of the `buried_tool` detector. |
| `TRACE_SIGNALS_MAGNET_MIN_IMPRESSIONS` | `traceSignals.floors.magnet.minImpressions` | `50` | A floor of the `magnet` detector. |
| `TRACE_SIGNALS_MAGNET_MIN_TOP3_IMPRESSIONS` | `traceSignals.floors.magnet.minTop3Impressions` | `20` | A floor of the `magnet` detector. |
| `TRACE_SIGNALS_MAGNET_MIN_TOP3_LOW` | `traceSignals.floors.magnet.minTop3Low` | `0.05` | A floor of the `magnet` detector. |
| `TRACE_SIGNALS_MAGNET_MAX_HIGH` | `traceSignals.floors.magnet.maxHigh` | `0.03` | A floor of the `magnet` detector. |
| `TRACE_SIGNALS_MAGNET_MAX_PICKS` | `traceSignals.floors.magnet.maxPicks` | `4` | A floor of the `magnet` detector. |
| `TRACE_SIGNALS_DEAD_TOOL_MIN_LEDGER_DAYS` | `traceSignals.floors.dead_tool.minLedgerDays` | `14` | A floor of the `dead_tool` detector. |
| `TRACE_SIGNALS_DEAD_TOOL_MIN_TURNS` | `traceSignals.floors.dead_tool.minTurns` | `200` | A floor of the `dead_tool` detector. |
| `TRACE_SIGNALS_SEQUENCE_CHAIN_MIN_PAIRS` | `traceSignals.floors.sequence_chain.minPairs` | `10` | A floor of the `sequence_chain` detector. |
| `TRACE_SIGNALS_SEQUENCE_CHAIN_MIN_LIFT` | `traceSignals.floors.sequence_chain.minLift` | `3` | A floor of the `sequence_chain` detector. |
| `TRACE_SIGNALS_SEQUENCE_CHAIN_MIN_CONDITIONAL` | `traceSignals.floors.sequence_chain.minConditional` | `0.4` | A floor of the `sequence_chain` detector. |
| `TRACE_SIGNALS_SEQUENCE_CHAIN_DEPENDENCY_SHARE` | `traceSignals.floors.sequence_chain.dependencyShare` | `0.8` | A floor of the `sequence_chain` detector. |
| `TRACE_SIGNALS_SEQUENCE_CHAIN_WORKFLOW_VIA_SEARCH` | `traceSignals.floors.sequence_chain.workflowViaSearch` | `0.5` | A floor of the `sequence_chain` detector. |
| `TRACE_SIGNALS_SEQUENCE_CHAIN_ALWAYS_SHARE` | `traceSignals.floors.sequence_chain.alwaysShare` | `0.75` | A floor of the `sequence_chain` detector. |
| `TRACE_SIGNALS_SIBLING_CONFUSION_MIN_CO_HIT_SHARE` | `traceSignals.floors.sibling_confusion.minCoHitShare` | `0.3` | A floor of the `sibling_confusion` detector. |
| `TRACE_SIGNALS_SIBLING_CONFUSION_MIN_SWAPS` | `traceSignals.floors.sibling_confusion.minSwaps` | `5` | A floor of the `sibling_confusion` detector. |
| `TRACE_SIGNALS_SIBLING_CONFUSION_MIN_SPLIT` | `traceSignals.floors.sibling_confusion.minSplit` | `0.2` | A floor of the `sibling_confusion` detector. |
| `TRACE_SIGNALS_ERROR_LOOP_MIN_ERRORS` | `traceSignals.floors.error_loop.minErrors` | `5` | A floor of the `error_loop` detector. |
| `TRACE_SIGNALS_ERROR_LOOP_MIN_LOOP_TURNS` | `traceSignals.floors.error_loop.minLoopTurns` | `3` | A floor of the `error_loop` detector. |
| `TRACE_SIGNALS_ERROR_LOOP_MIN_LOW` | `traceSignals.floors.error_loop.minLow` | `0.2` | A floor of the `error_loop` detector. |
| `TRACE_SIGNALS_NO_FOLLOW_THROUGH_MIN_N` | `traceSignals.floors.no_follow_through.minN` | `10` | A floor of the `no_follow_through` detector. |
| `TRACE_SIGNALS_NO_FOLLOW_THROUGH_MIN_K` | `traceSignals.floors.no_follow_through.minK` | `3` | A floor of the `no_follow_through` detector. |
| `TRACE_SIGNALS_NO_FOLLOW_THROUGH_WITHIN_MS` | `traceSignals.floors.no_follow_through.withinMs` | `30000` | A floor of the `no_follow_through` detector. |
| `TRACE_SIGNALS_NO_FOLLOW_THROUGH_MIN_LOW` | `traceSignals.floors.no_follow_through.minLow` | `0.1` | A floor of the `no_follow_through` detector. |
| `TRACE_SIGNALS_ABANDONED_SEARCH_MIN_TURNS` | `traceSignals.floors.abandoned_search.minTurns` | `30` | A floor of the `abandoned_search` detector. |
| `TRACE_SIGNALS_ABANDONED_SEARCH_MIN_LOW` | `traceSignals.floors.abandoned_search.minLow` | `0.1` | A floor of the `abandoned_search` detector. |
| `TRACE_SIGNALS_PADDING_SHARE_MIN_SEARCHES` | `traceSignals.floors.padding_share.minSearches` | `100` | A floor of the `padding_share` detector. |
| `TRACE_SIGNALS_PADDING_SHARE_MAX_PICK_RANK_P95` | `traceSignals.floors.padding_share.maxPickRankP95` | `3` | A floor of the `padding_share` detector. |
| `TRACE_SIGNALS_PADDING_SHARE_MIN_MEDIAN_TOP_K` | `traceSignals.floors.padding_share.minMedianTopK` | `8` | A floor of the `padding_share` detector. |
| `TRACE_SIGNALS_PADDING_SHARE_MIN_JUNK_LOW` | `traceSignals.floors.padding_share.minJunkLow` | `0.5` | A floor of the `padding_share` detector. |
| `TRACE_SIGNALS_PADDING_SHARE_PICK_CUTOFF` | `traceSignals.floors.padding_share.pickCutoff` | `5` | A floor of the `padding_share` detector. |
| `TRACE_SIGNALS_LATENCY_OUTLIER_MIN_N` | `traceSignals.floors.latency_outlier.minN` | `20` | A floor of the `latency_outlier` detector. |
| `TRACE_SIGNALS_LATENCY_OUTLIER_MIN_P95_MS` | `traceSignals.floors.latency_outlier.minP95Ms` | `10000` | A floor of the `latency_outlier` detector. |
| `TRACE_SIGNALS_LATENCY_OUTLIER_MEDIAN_MULTIPLE` | `traceSignals.floors.latency_outlier.medianMultiple` | `5` | A floor of the `latency_outlier` detector. |
| `TRACE_SIGNALS_UNSTABLE_INTENT_MIN_N` | `traceSignals.floors.unstable_intent.minN` | `8` | A floor of the `unstable_intent` detector. |
| `TRACE_SIGNALS_UNSTABLE_INTENT_MIN_DISTINCT` | `traceSignals.floors.unstable_intent.minDistinct` | `3` | A floor of the `unstable_intent` detector. |
| `TRACE_SIGNALS_UNSTABLE_INTENT_MAX_TOP_SHARE` | `traceSignals.floors.unstable_intent.maxTopShare` | `0.5` | A floor of the `unstable_intent` detector. |
| `TRACE_SIGNALS_REPEAT_INVOKE_MIN_N` | `traceSignals.floors.repeat_invoke.minN` | `10` | A floor of the `repeat_invoke` detector. |
| `TRACE_SIGNALS_REPEAT_INVOKE_MIN_K` | `traceSignals.floors.repeat_invoke.minK` | `3` | A floor of the `repeat_invoke` detector. |
| `TRACE_SIGNALS_REPEAT_INVOKE_MIN_CALLS` | `traceSignals.floors.repeat_invoke.minCalls` | `3` | A floor of the `repeat_invoke` detector. |
| `TRACE_SIGNALS_REPEAT_INVOKE_MIN_LOW` | `traceSignals.floors.repeat_invoke.minLow` | `0.1` | A floor of the `repeat_invoke` detector. |
| `TRACE_SIGNALS_FRAGMENTED_INTENTS_MIN_CLUSTERS` | `traceSignals.floors.fragmented_intents.minClusters` | `20` | A floor of the `fragmented_intents` detector. |
| `TRACE_SIGNALS_FRAGMENTED_INTENTS_MIN_LOW` | `traceSignals.floors.fragmented_intents.minLow` | `0.5` | A floor of the `fragmented_intents` detector. |
| `TRACE_SIGNALS_TOOL_SWITCH_MIN_TURNS` | `traceSignals.floors.tool_switch.minTurns` | `10` | A floor of the `tool_switch` detector. |
| `TRACE_SIGNALS_TOOL_SWITCH_MIN_SHARE` | `traceSignals.floors.tool_switch.minShare` | `0.2` | A floor of the `tool_switch` detector. |
| `TRACE_SIGNALS_EMPTY_RESULT_MIN_CAPTURED` | `traceSignals.floors.empty_result.minCaptured` | `20` | A floor of the `empty_result` detector. |
| `TRACE_SIGNALS_EMPTY_RESULT_MIN_SHARE` | `traceSignals.floors.empty_result.minShare` | `0.4` | A floor of the `empty_result` detector. |
| `TRACE_SIGNALS_EMPTY_RESULT_MIN_LOW` | `traceSignals.floors.empty_result.minLow` | `0.3` | A floor of the `empty_result` detector. |
| `TRACE_SIGNALS_UNKNOWN_TOOL_MIN_CALLS` | `traceSignals.floors.unknown_tool.minCalls` | `5` | A floor of the `unknown_tool` detector. |
| `TRACE_SIGNALS_UNUSED_TOOL_MIN_MODEL_CALLS` | `traceSignals.floors.unused_tool.minModelCalls` | `50` | A floor of the `unused_tool` detector. |
| `TRACE_SIGNALS_UNUSED_TOOL_MIN_TURNS` | `traceSignals.floors.unused_tool.minTurns` | `20` | A floor of the `unused_tool` detector. |
| `TRACE_SIGNALS_LONG_TURN_MIN_CALLS` | `traceSignals.floors.long_turn.minCalls` | `8` | A floor of the `long_turn` detector. |
| `TRACE_SIGNALS_LONG_TURN_MEDIAN_MULTIPLE` | `traceSignals.floors.long_turn.medianMultiple` | `3` | A floor of the `long_turn` detector. |
| `TRACE_SIGNALS_LONG_TURN_MIN_TURNS` | `traceSignals.floors.long_turn.minTurns` | `10` | A floor of the `long_turn` detector. |
| `TRACE_SIGNALS_LONG_TURN_MIN_SHARE` | `traceSignals.floors.long_turn.minShare` | `0.05` | A floor of the `long_turn` detector. |
| `TRACE_SIGNALS_LONG_TURN_MIN_TOOL_TURNS` | `traceSignals.floors.long_turn.minToolTurns` | `3` | A floor of the `long_turn` detector. |
| `TRACE_SIGNALS_LONG_TURN_MIN_TOOL_RATIO` | `traceSignals.floors.long_turn.minToolRatio` | `1.5` | A floor of the `long_turn` detector. |
| `TRACE_SIGNALS_BLOCKED_ACTION_MIN_CALLS` | `traceSignals.floors.blocked_action.minCalls` | `3` | A floor of the `blocked_action` detector. |
| `TRACE_SIGNALS_BLOCKED_ACTION_MIN_TURNS` | `traceSignals.floors.blocked_action.minTurns` | `2` | A floor of the `blocked_action` detector. |
| `TRACE_SIGNALS_IDENTICAL_RETRY_MIN_TURNS` | `traceSignals.floors.identical_retry.minTurns` | `3` | A floor of the `identical_retry` detector. |
| `TRACE_SIGNALS_IDENTICAL_RETRY_MIN_SHARE` | `traceSignals.floors.identical_retry.minShare` | `0.2` | A floor of the `identical_retry` detector. |
| `TRACE_SIGNALS_WAIT_HEAVY_MIN_CALLS` | `traceSignals.floors.wait_heavy.minCalls` | `10` | A floor of the `wait_heavy` detector. |
| `TRACE_SIGNALS_WAIT_HEAVY_MIN_SHARE` | `traceSignals.floors.wait_heavy.minShare` | `0.15` | A floor of the `wait_heavy` detector. |
| `TRACE_SIGNALS_WAIT_HEAVY_MIN_MEDIAN_MS` | `traceSignals.floors.wait_heavy.minMedianMs` | `10000` | A floor of the `wait_heavy` detector. |
| `TRACE_SIGNALS_TOKEN_HEAVY_MIN_TURNS` | `traceSignals.floors.token_heavy.minTurns` | `30` | A floor of the `token_heavy` detector. |
| `TRACE_SIGNALS_TOKEN_HEAVY_TOP_SHARE` | `traceSignals.floors.token_heavy.topShare` | `0.05` | A floor of the `token_heavy` detector. |
| `TRACE_SIGNALS_TOKEN_HEAVY_MIN_TOKEN_SHARE` | `traceSignals.floors.token_heavy.minTokenShare` | `0.4` | A floor of the `token_heavy` detector. |
| `TRACE_SIGNALS_TOKEN_HEAVY_MIN_RATIO` | `traceSignals.floors.token_heavy.minRatio` | `5` | A floor of the `token_heavy` detector. |
| `TRACE_SIGNALS_SYSTEM_TURN_FAILING_MIN_TURNS` | `traceSignals.floors.system_turn_failing.minTurns` | `20` | A floor of the `system_turn_failing` detector. |
| `TRACE_SIGNALS_SYSTEM_TURN_FAILING_MIN_LOW` | `traceSignals.floors.system_turn_failing.minLow` | `0.1` | A floor of the `system_turn_failing` detector. |
| `TRACE_SIGNALS_SYSTEM_TURN_FAILING_MIN_RATIO` | `traceSignals.floors.system_turn_failing.minRatio` | `2` | A floor of the `system_turn_failing` detector. |
| `TRACE_SIGNALS_AGENT_FAILING_MIN_CALLS` | `traceSignals.floors.agent_failing.minCalls` | `30` | A floor of the `agent_failing` detector. |
| `TRACE_SIGNALS_AGENT_FAILING_MIN_LOW` | `traceSignals.floors.agent_failing.minLow` | `0.05` | A floor of the `agent_failing` detector. |
| `TRACE_SIGNALS_AGENT_FAILING_MIN_RATIO` | `traceSignals.floors.agent_failing.minRatio` | `2` | A floor of the `agent_failing` detector. |
| `TRACE_SIGNALS_RELEASE_FAILING_MIN_RUNS` | `traceSignals.floors.release_failing.minRuns` | `30` | A floor of the `release_failing` detector. |
| `TRACE_SIGNALS_RELEASE_FAILING_MIN_LOW` | `traceSignals.floors.release_failing.minLow` | `0.03` | A floor of the `release_failing` detector. |
| `TRACE_SIGNALS_RELEASE_FAILING_MIN_RATIO` | `traceSignals.floors.release_failing.minRatio` | `2` | A floor of the `release_failing` detector. |
| `TRACE_SIGNALS_CALLER_MISUSE_MIN_CALLS` | `traceSignals.floors.caller_misuse.minCalls` | `20` | A floor of the `caller_misuse` detector. |
| `TRACE_SIGNALS_CALLER_MISUSE_MIN_LOW` | `traceSignals.floors.caller_misuse.minLow` | `0.05` | A floor of the `caller_misuse` detector. |
| `TRACE_SIGNALS_CALLER_MISUSE_MIN_RATIO` | `traceSignals.floors.caller_misuse.minRatio` | `2` | A floor of the `caller_misuse` detector. |
| `TRACE_SIGNALS_TOOL_MOSTLY_FAILING_MIN_CALLS` | `traceSignals.floors.tool_mostly_failing.minCalls` | `20` | A floor of the `tool_mostly_failing` detector. |
| `TRACE_SIGNALS_TOOL_MOSTLY_FAILING_MIN_LOW` | `traceSignals.floors.tool_mostly_failing.minLow` | `0.25` | A floor of the `tool_mostly_failing` detector. |
| `TRACE_SIGNALS_GAVE_UP_AFTER_FAILURE_MIN_FAILED_RUNS` | `traceSignals.floors.gave_up_after_failure.minFailedRuns` | `20` | A floor of the `gave_up_after_failure` detector. |
| `TRACE_SIGNALS_GAVE_UP_AFTER_FAILURE_MIN_LOW` | `traceSignals.floors.gave_up_after_failure.minLow` | `0.4` | A floor of the `gave_up_after_failure` detector. |
| `TRACE_SIGNALS_GAVE_UP_AFTER_FAILURE_WITHIN_MS` | `traceSignals.floors.gave_up_after_failure.withinMs` | `900000` | A floor of the `gave_up_after_failure` detector. |
| `TRACE_SIGNALS_STALLED_CALLS_MIN_CALLS` | `traceSignals.floors.stalled_calls.minCalls` | `20` | A floor of the `stalled_calls` detector. |
| `TRACE_SIGNALS_STALLED_CALLS_MIN_STALLS` | `traceSignals.floors.stalled_calls.minStalls` | `5` | A floor of the `stalled_calls` detector. |
| `TRACE_SIGNALS_STALLED_CALLS_MAX_MEDIAN_MS` | `traceSignals.floors.stalled_calls.maxMedianMs` | `2000` | A floor of the `stalled_calls` detector. |
| `TRACE_SIGNALS_STALLED_CALLS_MIN_STALL_MS` | `traceSignals.floors.stalled_calls.minStallMs` | `30000` | A floor of the `stalled_calls` detector. |
| `TRACE_SIGNALS_STALLED_CALLS_MEDIAN_MULTIPLE` | `traceSignals.floors.stalled_calls.medianMultiple` | `100` | A floor of the `stalled_calls` detector. |
| `TRACE_SIGNALS_TELEMETRY_GAP_MIN_UNITS` | `traceSignals.floors.telemetry_gap.minUnits` | `50` | A floor of the `telemetry_gap` detector. |
| `TRACE_SIGNALS_TELEMETRY_GAP_MIN_SHARE` | `traceSignals.floors.telemetry_gap.minShare` | `0.1` | A floor of the `telemetry_gap` detector. |
| `TRACE_SIGNALS_WORKFLOW_FAILING_MIN_RUNS` | `traceSignals.floors.workflow_failing.minRuns` | `20` | A floor of the `workflow_failing` detector. |
| `TRACE_SIGNALS_WORKFLOW_FAILING_MAX_COMPLETION` | `traceSignals.floors.workflow_failing.maxCompletion` | `0.8` | A floor of the `workflow_failing` detector. |
| `TRACE_SIGNALS_WORKFLOW_FAILING_MIN_FAILURE_LOW` | `traceSignals.floors.workflow_failing.minFailureLow` | `0.15` | A floor of the `workflow_failing` detector. |
| `TRACE_SIGNALS_WORKFLOW_SLOW_MIN_RUNS` | `traceSignals.floors.workflow_slow.minRuns` | `20` | A floor of the `workflow_slow` detector. |
| `TRACE_SIGNALS_WORKFLOW_SLOW_MIN_RATIO` | `traceSignals.floors.workflow_slow.minRatio` | `3` | A floor of the `workflow_slow` detector. |
| `TRACE_SIGNALS_WORKFLOW_SLOW_MIN_MEDIAN_MS` | `traceSignals.floors.workflow_slow.minMedianMs` | `5000` | A floor of the `workflow_slow` detector. |
| `TRACE_SIGNALS_WORKFLOW_FIXED_CHAIN_MIN_RUNS` | `traceSignals.floors.workflow_fixed_chain.minRuns` | `20` | A floor of the `workflow_fixed_chain` detector. |
| `TRACE_SIGNALS_WORKFLOW_FIXED_CHAIN_MIN_CORE_SIZE` | `traceSignals.floors.workflow_fixed_chain.minCoreSize` | `3` | A floor of the `workflow_fixed_chain` detector. |
| `TRACE_SIGNALS_WORKFLOW_FIXED_CHAIN_MIN_ORDER_STABILITY` | `traceSignals.floors.workflow_fixed_chain.minOrderStability` | `0.9` | A floor of the `workflow_fixed_chain` detector. |
| `TRACE_SIGNALS_SELF_CORRECTING_MIN_N` | `traceSignals.floors.self_correcting.minN` | `20` | A floor of the `self_correcting` detector. |
| `TRACE_SIGNALS_SELF_CORRECTING_MIN_K` | `traceSignals.floors.self_correcting.minK` | `5` | A floor of the `self_correcting` detector. |
| `TRACE_SIGNALS_SELF_CORRECTING_MIN_LOW` | `traceSignals.floors.self_correcting.minLow` | `0.1` | A floor of the `self_correcting` detector. |

### Outcome reading

The outcome reading behind Sentiment analysis (`readings/trace-signals/outcomes`).

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `TRACE_OUTCOMES_MAX_ASKS` | `traceOutcomes.maxAsks` | `400` | Fresh questions per run; 0 turns the questions off. |
| `TRACE_OUTCOMES_MAX_ASK_TOKENS` | `traceOutcomes.maxAskTokens` | `400000` | Estimated input tokens of a run's fresh questions. |
| `TRACE_OUTCOMES_REASONING` | `traceOutcomes.reasoning` | `off` | `auto` lets the questions that may reason do so; anything else is off. Values: `off`, `auto`. |
| `TRACE_OUTCOMES_MAX_MESSAGE_CHARS` | `traceOutcomes.maxMessageChars` | `1500` | Characters of a user's message a question reads. |
| `TRACE_OUTCOMES_MAX_REPLY_CHARS` | `traceOutcomes.maxReplyChars` | `1200` | Characters of an agent's reply a question reads. |
| `TRACE_OUTCOMES_SEARCH_RUN_MAX` | `traceOutcomes.searchRunMax` | `5` | The longest search run that is still one need. |
| `TRACE_SIGNALS_OUTCOMES_MIN_SESSIONS` | `traceOutcomes.minSessions` | `3` | An intent with fewer answers than this is still ranked on Sentiment analysis, its score marked as a hint. |

### Workflows

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `TRACE_WORKFLOW_MAX_ASKS` | `traceWorkflows.maxAsks` | `300` |  |
| `TRACE_WORKFLOW_MAX_JEV_TOKENS` | `traceWorkflows.maxJevTokens` | unset | The decide job's input-token cap; unset, `maxJudgeTokens`. |
| `TRACE_WORKFLOW_MAX_JUDGE_TOKENS` | `traceWorkflows.maxJudgeTokens` | `3000000` |  |
| `TRACE_WORKFLOW_MAX_LABELS` | `traceWorkflows.maxLabels` | `30` |  |

### Intent engine

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `RATEL_INTENT_ENGINE_STRONG` | `intentEngine.strong` | `0.6` |  |
| `RATEL_INTENT_ENGINE_WEAK` | `intentEngine.weak` | `0.3` |  |
| `RATEL_INTENT_ENGINE_TOOLS` | `intentEngine.tools` | `0.5` |  |
| `RATEL_INTENT_ENGINE_MARGIN` | `intentEngine.margin` | `0.1` |  |
| `INTENT_ENGINE_MAX_NAMES` | `intentEngine.maxNames` | `20` | Clusters one run names at most; 0 turns naming off. |
| `RATEL_INTENT_BM25_THRESHOLD` | `intentEngine.bm25Threshold` | `0.6` |  |
| `RATEL_INTENT_BM25_MARGIN` | `intentEngine.bm25Margin` | `0.1` |  |

### Query intents

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `QUERY_INTENTS_TRIGGER_COUNT` | `queryIntents.triggerCount` | `40` |  |

### Tool explorer

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `TOOL_EXPLORER_MAX_EDGE_ROWS` | `toolExplorer.maxEdgeRows` | `20000` |  |
| `TOOL_EXPLORER_MAX_SET_ROWS` | `toolExplorer.maxSetRows` | `10000` |  |
| `TOOL_EXPLORER_TIME_BUDGET_MS` | `toolExplorer.timeBudgetMs` | `360000` |  |
| `TOOL_EXPLORER_WINDOW_DAYS` | `toolExplorer.windowDays` | `30` |  |
| `TOOL_EXPLORER_MIN_SET_SUPPORT` | `toolExplorer.minSetSupport` | `5` |  |
| `TOOL_EXPLORER_MIN_SET_SHARE` | `toolExplorer.minSetShare` | `0.01` |  |
| `TOOL_EXPLORER_MAX_SET_CANDIDATES` | `toolExplorer.maxSetCandidates` | `5000` |  |
| `TOOL_EXPLORER_MIN_INTENT_UNITS` | `toolExplorer.minIntentUnits` | `5` |  |
| `TOOL_EXPLORER_INTENT_GROUP_RELEVANCE` | `toolExplorer.intentGroupRelevance` | `0.4` |  |
| `TOOL_EXPLORER_MAX_SESSIONS` | `toolExplorer.maxSessions` | `100000` |  |
| `TOOL_EXPLORER_MAX_CALLS_PER_SESSION` | `toolExplorer.maxCallsPerSession` | `500` |  |

### Topics

| Variable | Config key | Default | Description |
| --- | --- | --- | --- |
| `TOPICS_MAX_TURNS` | `topics.maxTurns` | `20000` |  |
| `TOPICS_NEW_MIN_TURNS` | `topics.newMinTurns` | `5` |  |
| `TOPICS_MAX_JUDGED_ASKS` | `topics.maxJudgedAsks` | `300` |  |
| `TOPICS_MAX_SENTIMENT_ASKS` | `topics.maxSentimentAsks` | `300` |  |
| `TOPICS_MAX_JUDGE_TOKENS` | `topics.maxJudgeTokens` | `2000000` |  |
