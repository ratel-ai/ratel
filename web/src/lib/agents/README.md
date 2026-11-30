# `lib/agents` — the Project Agent and the User Agent

The agents that answer in the Agent tab, on MCP and on Slack, and that run routines and make
cards. [ADR-0014](../../../../docs/adr/0014-agents-on-the-operations.md) records the architecture:
the tools are the MCP operations, a proposal is an operation call, the Project Agent acts as a
project service identity, a run is a job, and limits live in the platform edition.

Everything here is behind the `agents` flag (`FF_AGENTS`). The folder is at layer L7, beside
`lib/mcp` (ADR-0004).

| File | Holds |
|---|---|
| `config.ts` | `agentModelConfig`: the provider (Anthropic API or Bedrock), the key, the cheap model and the strong model. It follows the Claude client's rule: `ANTHROPIC_BACKEND=bedrock` never reads the key. `AGENTS_CHEAP_MODEL` and `AGENTS_STRONG_MODEL` override the default models. |
| `tools/toolset.ts` | `buildAgentToolset`: the MCP operations that the flags and the identity allow, in a Ratel SDK `ToolCatalog`, offered as the AI SDK tools `search_capabilities` and `invoke_tool`. Each call goes through `dispatchOperation`. An `act` call without a consent token returns `needs_proposal` and does not dispatch. Secret params are absent from the model's schemas and dropped from calls; `redactArgs` gives the form of args that may be stored. |
| `tools/risk.ts` | `riskClass` (`read` or `act`, from `mutates`; `propose` arrives with the cards) and `ConsentToken` (an accepted proposal or a person's explicit command). |
