# 17. A project is read for what it is: its profile

## Status

Accepted, behind the `projectProfiles` flag (`FF_PROJECT_PROFILES`), off by default. To be
superseded by [ADR 0019](0019-flows.md) (flows): the kind axes and the override go once flows are
on for every project.

It first shipped behind a flag. The flag was removed once the detector read all ten projects with
traffic in the 2026-11-26 census as what they are (#571). On 2026-12-04 the flag came back: the
profile changes how Agent health, Traces and Session replay read data, and a user-facing kind
picker is in question. A generic flow model (steps grouped by conversation or trace, with no
kind to detect) may replace it; see Consequences.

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
- With `projectProfiles` off, `projectProfileFor` reads null, so every page and MCP read is a chat,
  as before; the Project kind setting is hidden, `get_project_profile` and `set_project_profile`
  refuse, and the run-level issues raise nothing (their kinds stay measured, so an open one
  closes). The signal run still detects and stores the profile: data only.
- Completed counting a root error or a failed `ratel.run.outcome` is not behind the flag: it is a
  correctness fix that does not depend on the kind.
- Open question: whether a project kind should be read at all, or whether one flow model (a flow
  is a run's steps, grouped by conversation or else by trace; a step is a tool call, a model call
  or a pipeline step) shows what the traces hold, with no kind and no "missing content" to infer.
- The root-span reads are best-effort: a failed read drops the run-level facts, never the rest of
  the OpenTelemetry reading.
