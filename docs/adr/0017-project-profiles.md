# 17. A project is read for what it is: its profile

## Status

Superseded by [ADR 0020](0020-run-steps.md). The project kind (who we watch), its detection, the
Project kind setting and `get_project_profile` / `set_project_profile` are removed. What content
exists is read per step type behind `runSteps`, and the run-level issues below moved behind `runSteps`
too. It first shipped on for every project without a flag (#571); with `runSteps` off, every project
reads as before #571.

## Context

The console was built for one kind of project: a person asks, a model answers, tools run in
between. Many projects are not that. An agent host (Beluga MCP) sees the calls someone else's
agent makes to its tools and never the person's message. A tool server without trace context
sends one tool call per trace. A search gateway sees search queries. A pipeline runs on a
schedule. And a chat may send its message slots with the text empty because content capture is
off. All of them read "Message content isn't captured, turn it on in your SDK", are asked for
content and tool definitions, and miss the problems they really have.

## Decision

**Two axes, detected from counts we already store.** Who we watch (`conversational`,
`agent_host`, `tool_server`, `search_gateway`, `pipeline`) and what content exists (`text`,
`structure_only`, `none_by_design`, `partial`), read by a pure detector
(`web/src/lib/readings/trace-signals/project-profile.ts`) from the setup counts every signal run
takes, and stored with the run (`trace_signal_runs.summary.profile`). Content off is told from no
content by design: model calls exist and none carries text (`structure_only`), against no model
calls and an `invoke_agent` or tool root without an ask (`none_by_design`). Only `structure_only`
and `partial` may say "not captured".

**Automatic, with an override.** An organization admin may set either axis in project settings or
with `set_project_profile`; a null axis follows the detection (`project_profile_overrides`).

**One profile, read everywhere.** Agent health (setup nudges, "Not measured" for readings that
need words), Traces (a run timeline for agent hosts and tool servers), Session replay (runs per
conversation) and MCP read the same resolved profile (`profile-store.ts`), and one copy module
(`web/src/lib/views/project-profile/copy.ts`) says what a missing message means.

**Run-level issues that need no words** (`signals/detect-host.ts`): failures by release, one
caller misusing a tool, a tool failing on many calls, people giving up after a failed run, stalled
calls against the tool's own median, and telemetry gaps. A run fails when its last call failed,
its root span errored, or `ratel.run.outcome` says so.

## Consequences

- Projects stay separate: Beluga MCP and Beluga desktop are not joined by conversation id.
- The same failure may still be counted by more than one issue (an `error_loop`, a
  `tool_mostly_failing`, a self-correction); merging them is out of scope here.
- Health scores move where the run-level issues are found: they count like every other issue.
- A pipeline is only detected from positive evidence (prompts a system sent); a chat that sends no
  conversation id stays a chat (Moonby, DeepTree).
- Settled by ADR 0020: no project kind is read. One flow model shows what the traces hold, with no
  kind and no "missing content" to infer.
- The root-span reads are best-effort: a failed read drops the run-level facts, never the rest of
  the OpenTelemetry reading.
