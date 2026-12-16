# 19. Prompts and models are catalog items the SDK fetches

## Status

Accepted. On for every project: it first shipped behind one switch, `agentConfig` (Ratel Cloud's
`cloud-agent-config`), and the switch is removed.

## Context

The Catalog keeps a project's tools and skills. An agent's two other parts, its prompts (the
system prompt and other instructions it sends) and its model (the provider, the model id and the
call's settings), live only in its code. Changing either takes a code change and a deploy, and
Ratel cannot show them, compare them or later propose a change to them.

## Decision

**A prompt and a model are catalog items, kept in the platform and fetched by the SDK.** A person
creates, edits, publishes and archives them in the Catalog (Prompts, Models) or over MCP. The
agent fetches the published ones through the SDK and reads them locally on each request.

- **Two tables, the skills lifecycle.** `prompts` (name, description, text) and `model_configs`
  (name, description, provider, model, settings). Each has `status` (draft, published, archived),
  a `version` that every write bumps and guards (compare-and-swap), and a kebab-case `name` that is
  unique among the project's live rows. Only published rows are served. The code is in
  `web/src/lib/catalog/agent-config/`.
- **A prompt's variables are `{{name}}`.** A name is a letter or `_`, then letters, digits or `_`;
  spaces inside the braces are allowed. The SDK replaces each variable that has a value with the
  value as it is, and leaves the others as written. The conformance vectors
  (`agent-config/__fixtures__/agent-config-vectors.json`) pin the rule for the platform and the SDKs.
- **A model never holds a key.** The customer's code builds the client with its own credentials
  from `provider` and `model`. Settings are numbers, short strings or booleans; `temperature`
  (0 to 2), `topP` (0 to 1) and `maxOutputTokens` are checked, any other is passed through.
- **The SDK reads `GET /v1/agent-config`** with a project API key (`catalog:read`). The body is
  `{ configVersion, prompts, models }`; `id` is the name and `version` is the row's counter, so a
  turn can say which version it ran with. The strong ETag is a hash of the published rows' kinds,
  ids and counters, so an up-to-date client gets its `304` without the server reading any text.
  The SDK fetches at start, checks again on a timer, keeps the last good copy on any failure, and
  uses the fallback in the code when an item is missing or the platform cannot be reached.
- **At most 500 live items of each kind per project**, so the body the SDK fetches stays bounded.
- **On for every project.** It first shipped behind the `agentConfig` switch; the pages, the
  session routes, the MCP operations and the pull now need no switch.
- **The contract is the SDK's (ADR-0007).** The same schema and vectors are
  `protocol/agent-config/v1/` in `ratel-sdk`; a change starts there and stays additive. The SDKs
  read it as `platform.experimentalAgentConfig` (TypeScript) and
  `platform["experimental_agent_config"]` (Python).

## Consequences

- Changing an agent's prompt or model is a publish in the Catalog, not a deploy, for agents that
  read them through the SDK. Agents that do not are unchanged.
- An improvement step (Ratel proposing a prompt or a model change and proving it in the eval
  gate) can target these items later, because each has a name, a version and a lifecycle.
- Every published change reaches every agent that reads it within one timed check. A gradual
  rollout is a later step. Prompts keep a history of their versions since
  [ADR-0030](0030-prompt-versions-and-proposed-edits.md); models keep one version.
