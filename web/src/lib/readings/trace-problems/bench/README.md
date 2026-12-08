# `readings/trace-problems/bench`

A test set for the Session issues rules: generated sessions and runs where every fault, the step it
shows at and its cause are known because they were planted. It scores each rule, so a new rule or a
changed threshold is judged before it reaches a project. Pure and deterministic: no database, no
model, no environment, and the same build every time.

| File | Holds |
|---|---|
| `domains.ts` | three made-up domains (support, coding, log analysis) that give the same roles to different tool names and error messages; log analysis is held out |
| `builder.ts` | the row writer (one row a call, with its run, harness and a model call's finish reason), a seeded generator, and a run's summary from its rows |
| `cases.ts` | `buildBench(anchor)`: per domain, a session window (faults of every per-session kind, look-alikes, three clean sessions or more for each other one) and window scenarios (a recovery path, a harness that fails more, a tool that got worse from one day on, runs that end without an answer with a planted cause and spread at random), each beside a look-alike or clean window; and, read with waiting and delegating tools left out (`BenchWindow.waits`), an ordinary tool that got slower beside a sub-agent's work that got longer and a person who answers later, which are not a slower tool; and runs cut at a time limit because one tool takes the time, with the same calls as every other run (time is the cause), beside the same slow runs cut no more often than the others (no cause) |
| `score.ts` | `scoreBench(windows, thresholds)`: per kind, precision and recall, the step (exact and within one step) and the cause, for all domains and for the held-out one; `scoreTable` prints it |
| `bench.test.ts` | the scores pinned, the build checks, and proof that the score can fail |

How a kind is scored:

- Per-session kinds are read from the rules' own output, session by session, on the session windows.
  A kind reported where it was not planted is a false positive; a look-alike that reports what it
  resembles is one too. The step is the event the fault was planted at; the cause is the tool it is
  about.
- Window kinds are read as the page lists them (`analyzeProblems` with the evidence check), window by
  window, and any window issue listed that was not planted is a false positive in every window. The
  step is found when the issue's occurrences hold nine in ten of the planted steps; the cause is the
  detour tool, the harness, the day, or the run driver's tool (none, where the fault was spread at
  random).
- The root cause (`causes.ts`, the `root` column) is scored where one was planted or spread at random:
  an error carried by one release, sessions that end on a failure on one agent, cut answers of one
  model, runs that grow with one tool's results, a tool that got worse with a release on the day of
  the change; and each of them spread at random, or with a release days before the change, where
  none should be named. The errors and endings of the session window are spread at random too, so
  any cause named on them is wrong. The windows of a release with a change are scored for the root
  cause alone: the change itself is scored on its own scenario.

The faults are written at each rule's own definition, so today's rules score full marks here. That
makes the bench a guard against regressions and the yardstick for new rules. It is not a measure of
accuracy on real traces: that is read on held-out projects, never on the cases a rule was written from.
