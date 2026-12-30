# 34. Each model call asks one port which provider serves its organization

## Status

Accepted (FCI-131). No flag: seam only, the OSS adapter returns the same provider as before.

## Context

Customer content goes to third parties: decision vendors (closed-set questions), Claude (text,
evals, the agents), other text vendors, embeddings and sandbox VMs. Each call took its provider
from the deployment's configuration (`DECISION_PROVIDER`, `ANTHROPIC_BACKEND`, `ANTHROPIC_API_KEY`
and the vendor keys), so one process sent every organization's content to the same place.

The Cloud edition must answer per organization: an `eu` organization on Bedrock EU and an EU
decision vendor, a `us` organization on the Anthropic API and OpenAI. That needs one place where a
call asks, with the organization, which provider serves it.

## Decision

**One port.** `ProviderRoutingPort` (`web/src/lib/contracts/provider-routing.ts`), optional in
`CompositionPorts` as `providerRouting`:

```ts
forOrganization(organizationId: string): Promise<{
  decisions: DecisionVendorName | null; // openai | typesafe | levanto | google | custom
  claude: "api" | "bedrock" | null;
}>
```

`null` means none: the organization gets no model of that kind, and each feature reports itself as
not available, as it does today without a key. The port names a provider only. The keys, the
addresses and the models stay the deployment's configuration. A failure rejects, and the call that
asked is not made: no call goes out on a guess.

**The open-source adapter** (`lib/adapters/oss/provider-routing.ts`) gives every organization what
the configuration names: the vendor `DECISION_PROVIDER` names (OpenAI when unset, none for a name
that is not a vendor), Bedrock for `ANTHROPIC_BACKEND=bedrock`, the API when it is unset, none for
any other value. Its test enumerates the settings (vendor, legacy engine, keys, backend, API key,
Bedrock bearer token) and holds it to the resolution from before the port.

**Where a call asks.** `providersFor(organizationId)` and `providersForProject(projectId)`
(`lib/platform/provider-routing.ts`) ask the edition's port. A project's organization comes from
the projects table (`getProjectById`). Without an edition's port they answer `{}`: the call keeps
its own configuration and no project is read. That answer equals the open-source adapter's for
every setting (its test), and it keeps a call that passes its own configuration (a test, a script)
on that configuration. A call with no organization also gets `{}`.

**Each call takes an explicit choice.** Undefined is the configuration; a value is the
organization's:

- `resolveDecisionEngine(config, vendor?)`, `decisionEngineConfigured(config, vendor?)`,
  `judgeFromConfig(config, { vendor })`, `decisionClosedQuestions({ vendor })`,
  `vendorClosedQuestions(vendor)`, `projectClosedQuestions(projectId)`. `decisions.apiKey`, `decisions.baseUrl` and
  `decisions.model` belong to the vendor the configuration names; another vendor named for an
  organization is reached with its own key, address and model only. `vendors.sageBaseUrl`
  (`SAGE_BASE_URL`) is Sage's address in both cases, so an edition that promises a region sets it.
- `anthropicClient(options, config, backend?)`, `anthropicConfigured(config, backend?)`,
  `servingBackend(config, backend?)`, `models.text`/`models.chat`/`claudeFor` with `{ claude }`,
  `agentModelConfig(config, claude?)`. One process can hold an API client for one organization and
  a Bedrock client for another. A Bedrock choice never reads `ANTHROPIC_API_KEY`, and a Bedrock
  bearer token still gives no client.

**The spend line names the backend that served the call.** A routed Claude call passes `backend`
to `trackModelCall` (`servingBackend`, or the agent's provider); `model-call.ts` reads
`ANTHROPIC_BACKEND` only for a call that names none.

**Job entries route; the functions below them take the choice.** A job handler (`register.ts`) or
an action resolves the providers once and passes them down (`labelProjectWorkflows`,
`assignProjectTopics`, `runIntentEngine`, `liveProposeDeps`). A function called without them keeps
the configuration, so its tests and scripts are unchanged.

**Ratel's own spans follow the same promise.** An operator can export Ratel's model calls, agent
runs and MCP tool calls, with their text, to a Ratel project of its own. That project can be
analyzed in another region. So the exporter of both exports has one guard in front of it
(`lib/platform/otel/text-guard.ts`), and an edition may say which organizations' text may leave
(`TelemetryPort.organizationsWithExportableText`, asked once per batch). With a rule, a span keeps
its text only when the rule names every organization that the span is about. No subject, an unknown
id, a failed read or a late answer exports the metadata only (names, ids, model, tokens, cost,
timing, outcome), from a list of what may stay. Without a rule (the open-source edition) nothing
changes. The words of Ratel's own agents never leave where a rule exists: a User Agent carries words
between the organizations of its user, and a Project Agent keeps what it was asked, so no id says
whose they are (`withAgentText`: the calls of both agents, and the MCP tools that read or write
their threads, cards, memory and routines, or the improvement loop, where a finding is the title of a
fix). Words that a member accepts into ordinary project data (a prompt, an alert, an eval) are that
project's data. The guard runs after the call, in the batch exporter, so it cannot delay or fail the call.

### Inventory

Each outbound call of `web/src` that carries customer content to a third party.

| Capability | Call sites | Setting today | Organization at the call site | Routed through the port |
|---|---|---|---|---|
| Match-quality judge (decisions) | `synthesis/match-quality/job.ts` → `judges.ts` | `DECISION_PROVIDER`, `decisions.*`, vendor keys | yes (project) | yes |
| Match-quality analyst (Claude) | `synthesis/match-quality/job.ts` (`models.text`) | `ANTHROPIC_BACKEND`, `ANTHROPIC_API_KEY` | yes (project) | yes |
| Workflow names and decisions | `readings/trace-signals/workflows/label-job.ts`, `decide-job.ts`, job `label_workflows` | both | yes (project) | yes |
| Label gate of a signal run | `readings/trace-signals/signals/compute-job.ts` (`canLabel`) | both | yes (organization) | yes |
| Topics: names, placement, sentiment | `readings/topics/job.ts`, job `assign_topics` | both | yes (project) | yes |
| Intent names | `readings/intent-engine/names-job.ts`, `job.ts`, job `cluster_intents` | Claude | yes (project) | yes |
| Outcome questions (Sentiment analysis) | `readings/trace-signals/outcomes/run-job.ts`, `views/traces/sentiment/page-load.ts` | decisions | yes (project) | yes: the edition's `closedQuestions` port names its vendor and is asked only for an organization with that vendor; else the core's engine |
| Session issue judge, checks and reads | `views/health/issue-judge/job.ts` | both | yes (organization) | yes; the checks and reads ask the edition's `closedQuestions` port as the outcome questions do |
| Eval judge | `views/evals/adapters/decision-judge.ts` (`judgeFor(subject)`) | decisions | yes (organization) | yes: the core's judge. The edition's `evalJudge` port wins and routes itself |
| Change selection | `views/repositories/selection/classify.ts` via `before-after/check.ts` | decisions | yes (project) | yes |
| Ask suggestions | `views/ask/suggest-pick.ts` | decisions | yes (project) | yes |
| Scorer judge | `views/scorers/judge.ts`, `sweep.ts` | decisions | yes (project of each scorer) | yes |
| Ask in words | `views/ask/model.ts` via `draft.ts` | Claude | yes (project) | yes |
| Scorer and alert drafts | `views/scorers/draft-actions.ts`, `views/alerts/draft-actions.ts` | Claude | yes (project) | yes |
| Fix drafts | `views/fix-drafts/job.ts`, `resolve.ts`, `model.ts` | Claude | yes (project) | yes |
| Prompt edits | `views/prompt-edits/register.ts`, `wiring.ts`, `model.ts` | Claude | yes (project) | yes |
| Evals: replay, stand-ins, judges, test drafts | `views/eval-gate/models.ts` from `eval-gate/service.ts`, `session-replay/job.ts`, `task-evals/post-ship.ts`, `simulation-job.ts`, `run-to-test.ts`, `task-scorers/judge.ts` | Claude | yes (project or organization) | yes |
| Code agent detection | `views/repositories/code-agents/adapters/claude-facts-model.ts` | Claude | yes (project, per call) | yes |
| Project Agent, User Agent, investigations | `agents/runtime/job.ts` (`agentModelConfig`, `languageModelFor`), `agents/routines/system/investigate.ts` | Claude | yes (project, organization) | yes |
| Feature gates and notices | `views/ask/model.ts` (`askConfigured`), onboarding alert step, `agents/drain-gate.ts`, the agent's notice | Claude | no | platform-level: they say whether the deployment offers a feature; the call itself routes |
| Console model settings and checks | `console/settings/models.ts`, `console/model-features/checks.ts`, `readings/models/explain.ts` | both | no | platform-level: they show and test the deployment's configuration |
| Named-model helpers | `anthropicLabelComplete`, `anthropicAnalystDeps`, `anthropicNamesComplete`, `anthropicTopicNamer` | Claude | no | platform-level: scripts and tests that name a model |
| Other text vendors | `readings/models/providers/*` (`MODEL_VENDOR`: OpenAI, Google, Bedrock, OpenRouter, Vercel, custom) | `MODEL_VENDOR`, vendor keys | through the kit | platform-level: the port names a Claude backend; a deployment that names another vendor keeps it for every organization |
| Embeddings (Playground) | `adapters/oss/embedding-provider.ts`, `composition.embeddingProvider` | `EMBEDDING_*`, `OPENAI_API_KEY` | no (`embed(texts)`) | platform-level: an edition port; Cloud supplies its own |
| Simulated tool answers, sandbox builds | `composition.simulatorModel`, `composition.sandboxBuilder`, Ratel Cloud remote (ADR-0015) | edition, Ratel Cloud key | yes (subject) | platform-level: edition ports that route themselves |
| Sandbox VMs | `composition/remote-vms.ts` (`RemoteVmProvider`) | VM service | yes (project) | platform-level: the VM service decides where a VM runs (ADR-0015) |

## Consequences

- The Cloud edition supplies `providerRouting` in `#ee-composition` and answers per organization;
  the core changes nothing more. It must keep the keys of every provider it names in the
  deployment's configuration.
- A decision call uses the wire format, the model and the log label of the vendor that serves it:
  each feature builds its client with `engineClient` (`decisions/client.ts`).
- A dollar cap prices a vendor named for an organization at the price of the model that vendor
  uses: `MODEL_PRICES`, else its list price, else the budget price of the model (ADR-0018 §8). `DECISION_MODEL`
  counts for the configured vendor only; `OPENAI_DECISIONS_MODEL` counts wherever OpenAI serves.
- A gate that reads the configuration can offer a feature that an organization routed to none
  then reports as not available.

## Amendment (2026-12-18): Claude on Bedrock in each geography, platform calls, thresholds

- **`bedrock-us`.** The Claude backend is `api`, `bedrock` or `bedrock-us`. `bedrock` keeps its
  meaning (EU inference profiles, signed in eu-central-1); `bedrock-us` is the same model ids
  through the US profiles (`us.anthropic.…`, signed in us-east-1). `ANTHROPIC_BACKEND` accepts both.
  The agents read the same geography (`contracts/claude-bedrock.ts`), so no Region is copied.
  Ratel Cloud runs every Claude call on Bedrock: `eu` organizations on `bedrock`, `us` ones on
  `bedrock-us`.
- **Calls with no organization.** A platform-level call (a job with no organization, a project
  whose organization is not found) asks the port's optional `forPlatform()`. Null, or no method,
  keeps the configuration as before. Without it, an edition that promises a region could not keep
  such a call in that region: the configuration's default would decide.
- **Thresholds per vendor.** `DECISION_MIN_CONFIDENCE` counts only for the vendor the deployment
  names: a threshold measured on one vendor says nothing about another an organization is routed
  to. `DECISION_MIN_CONFIDENCE_BY_VENDOR` (`levanto=0.8,openai=0.8`) sets one per vendor and wins.
- **Number.** This record was written as 0031, then 0032; main took both numbers first (the Kafka
  client, the alert incidents), so it is 0034.
