# 28. A project is one repository in one environment, with sources inside it

## Status

Accepted. Changes the "Projects stay separate" consequence of
[ADR 0017](0017-project-profiles.md). Builds on [ADR 0020](0020-run-steps.md) (run steps). The
build is tracked by the plan "One Ratel project per repository, with sources inside it".

## Context

Today a team that runs an agent and an MCP server from one repository makes two projects. Ratel
does this itself: `ratel-platform` prod sends its model-call spans to `ratel-app-prod` and its MCP
tool-call spans to `ratel-app-mcp-prod`. The two halves of one product are read apart. A failure
that starts in a model call and ends in a tool call shows in neither project whole.

The spans already say which part of the repository they come from. At ingest
(`web/src/lib/ingest/otlp/dimensions/`), `agent.ts` sets `agent_key` (an agent attribute, a
framework's agent span, else `service.name`), and `mcp.ts` sets `mcp_server` and its role
(`provided` for the server side, `consumed` for the client side). But Health (`trace_turns`,
`trace_signals`), Tasks (`trace_workflow_labels`) and Intents (`intent_engine_state`,
`intent_clusters`) are keyed by `project_id` only. None of them can show one part alone, so the
only way to read one part was a project of its own.

ADR 0017 wrote this down as a consequence: "Projects stay separate: Beluga MCP and Beluga desktop
are not joined by conversation id." ADR 0020 removed the project kind and reads every project by
the steps its traces show. It left the project boundary as it was.

## Decision

**A project holds every trace from one repository in one environment.** Its agents, its MCP server
and its other jobs send to the same project. A second environment (staging, prod) is a second
project. A second repository is a second project.

**A source is a part of the project that sends traces.** There are two kinds, from the two
dimensions ingest already sets:

1. **Agent**: the `agent_key` of the span. A trace with no agent attribute keeps the key from
   `service.name`, and it is an agent too. A scheduled job or a pipeline is an agent. We add no
   new word for a non-agent source: "workflow" already means the mined tool sequences in Tasks
   (decision of FCI-75: keep them as agents).
2. **MCP server**: the `mcp_server` of a span with role `provided`.

**MCP clients are callers of the MCP server, not agents of the project.** After the merge, MCP
tool-call spans carry `gen_ai.agent.name` from the client (for example `claude-code`). These
clients are not shown in the Agents list next to the project's own agents. They show under the MCP
server, as its callers (decision of FCI-76).

**Health, Tasks and Intents show all sources together or one source.** "All sources" is the
default and reads as the project reads today. One source filters the same readings to its spans.

**Run steps stay the reading model.** ADR 0020 reads a project by the step types its traces show,
not by a kind. A project with many sources has many step types, and that needs no change: a source
filter narrows which steps are read, it does not add a kind.

## Consequences

- ADR 0017's "Projects stay separate" no longer holds for parts of one repository. An agent and the
  MCP server it ships with are one project. Two products from two repositories (Beluga MCP and
  Beluga desktop) are still two projects, and they are still not joined by conversation id.
- Readings keyed by `project_id` only must also carry the source: `trace_turns`, `trace_signals`,
  `trace_workflow_labels`, `intent_engine_state` and `intent_clusters`. The ingest dimensions do not
  change.
- The Agents list shows only the project's own agents. MCP clients are counted under the MCP server.
- The console and MCP keep parity: the source filter is an argument of the MCP operations too.
- We try it on ourselves first. `ratel-platform` prod and staging send model-call and MCP tool-call
  spans to the app project, and `ratel-app-mcp-prod` is retired. Its history is not moved.
- A project that mixes two environments is still wrong. The source split does not replace the
  environment split.
