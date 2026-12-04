# `readings/trace-problems`

The rules behind Agent health's Session issues page: what goes wrong inside sessions, read from
`trace_events` rows alone. Pure: no database, no model, no environment. It imports only itself,
`ingest/pricing` (a model call's cost) and `readings/tool-explorer/reliability` (error classes);
`analyze.test.ts` fails on any other import.

| File | Holds |
|---|---|
| `types.ts` | the row a reader hands in (`ProblemEventRow`), a session's timeline, an issue (`Problem`) and its kinds |
| `timeline.ts` | rows to sessions: a start paired with its end or error, searches, model calls, the time a session waited on each call |
| `fingerprint.ts`, `errors.ts`, `hints.ts` | an error message's stable key and class, errors added up by tool and message, and what a message says to change |
| `detect-session.ts` | the issues of one session: retries of a failing call, repeated calls, loops, slow calls, large arguments, runs of searches, guessed tool names, a session that ends on a failure |
| `baselines.ts`, `detect-window.ts`, `diagnosis.ts` | each tool's own figures over the window, and the issues read against a control: extra steps after an error, a tool failing more on one agent, a tool that got worse from one day on |
| `evidence.ts`, `proof.ts`, `capabilities.ts` | whether the traces hold an issue's cause, its six parts (scope, effect, cause, control, target, change), the proof a fix would stand on, and what the project's telemetry can and cannot say |
| `importance.ts` | which issues with evidence are worth a row; the rest are counted as smaller issues |
| `waste.ts` | what each cause wastes, every call counted once, on one unit (calls) when evidence is required |
| `target.ts` | how an issue's number is read again from timelines, for a fix that was applied |
| `groups.ts`, `copy.ts` | the group an issue is listed under and its words |
| `analyze.ts` | `analyzeProblems(rows, options)`: the whole reading of a window |
| `thresholds.ts` | every threshold, as constants; `resolveProblemThresholds(env)` takes overrides from a caller |
| `testing.ts` | builders for the tests |
