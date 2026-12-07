# 20. Flows: one model of steps for every project

## Status

Accepted, behind one switch, `flows` (`FF_FLOWS`; Ratel Cloud's `cloud-flows` in Admin › Flags),
off by default. Supersedes the project kind of [ADR 0017](0017-project-profiles.md): its detection,
its picker and its MCP tools are removed. Off, everything reads as before #571.

## Context

ADR 0017 fixed a real problem: projects that are not chats (an agent host such as Beluga MCP, a
tool server, a pipeline) were asked to "turn on message content" and missed the problems they
really had. It did so by detecting a project kind (who we watch, what content exists), reading
every page through it, and letting an admin set the kind when the detection was wrong.

That answer has three costs. Users do not think in our categories, so a kind picker asks them to
fix our guess. A real project is often more than one kind (a chat with a nightly pipeline). And
each new kind needs its own copy, views and detectors. The kind also shipped on for every project
without a flag, though it changes how Agent health, Traces and Session replay read data.

The traces already say what a project does. Tasks mining shows this for tool calls: runs with the
same tools in the same order, each step's fail rate, retries and time. It reads tool calls only,
because the turn ledger keeps search, invoke and agent steps and no model call or other span.

## Decision

**A flow is a run's steps; a step is whatever the spans show.** A run is one turn: one trace's
spans. The conversation (`otel_spans.session_id`) links turns and is counted per flow, but is not
the unit: grouping by conversation made each hours-long agent-host conversation a flow of its own,
and nothing grouped. A step is any span, named as the
Traces view names it (`web/src/lib/ingest/otlp/step-kind.ts`): a model call, a tool call, a
search, an agent step, or any other span by its own name (a memory read, a handoff, a pipeline
stage). A span inside a model, tool or search call (its HTTP request) is part of that step.

**One reading, the same numbers for every project.** `readings/trace-signals/flows/` folds a
window's spans (the newest 50,000 at most) into: per step, calls, failures, retries (the same step
right after it failed), the median time and the median own time (less the steps inside it, so an
agent's root does not always read slowest); per hop, the runs that moved from one step to the
next; and the commonest shapes (the same steps in the same order, repeats collapsed) with runs,
finish rate and run time. The signal run stores it as `summary.flows`, best-effort.

**No kind, and nothing missing.** Nothing is expected that the spans do not show, so no page says
"not captured" for a step type the project never sends. With `flows` on,
`projectProfileFor` returns only what content the traces hold (`flows/content.ts`, from the stored
setup facts) and no kind (`watch` null): without a model call, Agent health asks for no model
call, content or tool definitions, Traces and Session replay say "No message in these traces" and
read the trace as runs on a time axis; model calls without their words still say capture is off. Configuration comes from what users
choose to show and how they define tasks, intents and fixes, not from a kind.

**Behind a flag, read beside the ledger.** The reading reads `otel_spans` directly and leaves the
turn ledger as it is: widening the ledger's step kinds would change turn segmentation and every
detector even with the flag off. Off, nothing is read, stored or shown (Insights › Flows answers
404 and the rail hides it).

## Consequences

- One switch for the whole fix: `flows` turns on the flows reading and page, content asked for
  per step type, and ADR 0017's run-level issues (failures by release, stalled calls, gave up
  after a failure) with the root-span reads they need. There is no separate project-kind switch.
- No project kind is read, stored or shown. The `project_profile_overrides` table stays until a
  later migration drops it, so this change deletes no data.
- Content is asked for per step type that is seen: model calls with empty text mean content is
  off. A project with no model calls is asked for nothing about content.
- A busy window reads its newest spans and says so. Medians keep at most 400 timings per step.
- Tasks still mine tool calls from the ledger. Moving Tasks onto flow steps is the next step, and
  needs model calls and other spans as ledger steps behind this flag.
