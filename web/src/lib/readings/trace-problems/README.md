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
| `detect-run.ts` | runs that ended without an answer (`run_no_answer`): a run (one OTel trace) whose last model call was cut off and that has no span with an error. Where the project's model calls report finish reasons, a cut-off call is read by the rule Agent health reads "Aborted" with (`modelCallCutOff` in `trace-signals/signals/cut-off.ts`, the one import from outside the library beside pricing and the error classes); where none do, it is a last model call with no output tokens, read only where 80% of runs or more report output tokens. Task completion is not read. Two causes are looked for, and the issue stands without either: a time limit (most of these runs stop at one time, which runs that answer almost never reach) and a driver (`runDriver`: the number of tool calls, one tool, or one tool in a run of that many calls, at 3 times the rate of the other runs or more, in both halves of the window, over a fifth of these runs or more; a tool is named only when it explains more than the number of calls alone). It carries no fix |
| `detect-model.ts` | issues read from model calls alone, only where evidence is required: an answer cut at its output limit (`answer_truncated`: a finish reason of `length` or `max_tokens`, read only where model calls report finish reasons; the limit is named when most cut answers end at one size) and a context that keeps growing (`context_growth`: a run of 6 model calls or more whose last input is 3 times the first or more, 2,000 tokens a step or more, rising at 80% of steps; read only where runs send a model call per step; the step where growth starts and the tool called most while it grew are kept). Neither carries a fix yet |
| `detect-result.ts` | an error hidden in an ok result (`hidden_error`), only where evidence is required: a call that reported no error, whose captured result text opens with one (ingest's `resultErrorOf` stores only its class as payload `result_error`: `exception`, `denied`, `timeout`, `http`, `error`, `failed`; never the text), and that the agent did not call again at once. A result whose structure says it failed is a failed call already (`resultFailure`). One issue a tool; its rate is over the tool's calls whose result was captured. Events ingested before the flag carry none. No fix yet |
| `baselines.ts`, `detect-window.ts`, `diagnosis.ts` | each tool's own figures over the window, and the issues read against a control: extra steps after an error, a tool failing more on one agent, a tool that got worse from one day on |
| `evidence.ts`, `proof.ts`, `capabilities.ts` | whether the traces hold an issue's cause, its six parts (scope, effect, cause, control, target, change), the proof a fix would stand on, and what the project's telemetry can and cannot say |
| `importance.ts` | which issues with evidence are worth a row; the rest are counted as smaller issues |
| `waste.ts` | what each cause wastes, every call counted once, on one unit (calls) when evidence is required |
| `target.ts` | how an issue's number is read again from timelines, for a fix that was applied |
| `groups.ts`, `copy.ts` | the group an issue is listed under and its words |
| `analyze.ts` | `analyzeProblems(rows, options)`: the whole reading of a window |
| `thresholds.ts` | every threshold, as constants; `resolveProblemThresholds(env)` takes overrides from a caller |
| `testing.ts` | builders for the tests |
| `bench/` | the test set every rule is scored on: planted faults, clean sessions and look-alikes in three domains, one held out (see its README) |
