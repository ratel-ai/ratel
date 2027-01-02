# 39. Console hooks: named moments of the console that an edition can answer

## Status

Accepted 2026-12-29. Builds on [0014](0014-editions-ports-and-client-versions.md).
`web/src/lib/contracts/console-hooks.ts`.

## Context

An edition can set limits: projects, days of trace history, the budget of the agent. At a limit,
the console refuses and says the reason. An edition wants to act at that moment, for example with
a dialog of its own. The ports of 0014 run on the server, and a port that returns a component puts
the interface of the edition in each place of the core that has a limit. The core must also stay
neutral: it cannot say what an edition does with the moment.

## Decision

1. **A console hook is a named moment of the console.** The core calls it with facts, and an
   edition can answer. A `before...` hook asks: `"handled"` stops the core, `"continue"` lets it go
   on. An `on...` hook tells: it has no answer. There are three: `beforeCreateProject`,
   `beforeOpenHistory` and `onAgentBudgetReached`.
2. **It runs in the browser.** The moment is an action of a person on a page, and the answer is an
   interface on that page. The edition installs its hooks from its `ConsoleOverlays` component
   (`installConsoleHooks`). A component of the core that depends on a hook draws again when an
   edition installs or removes it (`useHasConsoleHook`).
3. **It can only fail open.** No hook, an error, or no answer in one second is `"continue"`. An
   error goes to the client error report. A defect of an edition then never blocks a person: the
   console does what it does without the edition.
4. **It is never a permission.** Code in the browser can be skipped, and a hook fails open. So the
   server keeps its check of each limit: the project quota, `traceHistoryDays` in each read of the
   Traces tabs, and the agent budget before each model call.
5. **The input is facts, and it crosses as data.** A hook gets ids, counts and dates, never words to show.
   The refusal of the agent happens in a background run, so the run stores the cap and the reset
   date on its last message (a `limit` part), and the page that watched the run tells the hook.
6. **The contract changes by addition.** A new moment is a new optional key.

The open-source edition installs no hook and sets no limit, so nothing changes there.

## Consequences

- An edition that lets a person go on at a limit gets the refusal of the server, with the reason
  that the console shows today.
- With a hook, "New project" is on at the limit, because the hook is what answers the click.
- An `on...` hook can take its time: nothing waits for it.
- A `before...` hook that answers after one second is late: the console went on. A hook that opens a dialog
  must answer `"handled"` at once, and not wait for the person.
- `traceHistoryDays` limits the Traces tabs only. The page of one trace opens at each age, because
  alerts, incidents and fixes link to it. Dashboards, Explore, the API, MCP and RQL read the full
  history.
