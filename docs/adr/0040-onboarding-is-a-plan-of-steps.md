# 40. The onboarding is a plan of steps that an edition can change

## Status

Accepted 2026-12-29. Builds on [0014](0014-editions-ports-and-client-versions.md).
`web/src/lib/contracts/onboarding-plan.ts`.

## Context

A new person went through a flow of pages before they saw the product, then met a setup guide, a
checklist and a tour on the Overview. Each one had its own idea of what was left to do. An edition
could change the backdrop of the flow, and nothing else: not the order, not a step, not a field.

## Decision

1. **The project comes first, and the setup is cards.** `/onboarding` is one card that names the
   project. The person is then on the Overview, where one setup card at a time is in front: GitHub,
   traces, the first run, what to watch. After them the same place shows the cards of the agent.
2. **The order is data.** The core has one list (`CORE_PLAN`, `lib/console/onboarding/plan/core.ts`)
   with two places: `before` the project, and `cards`. To change the order of the core is one line.
3. **An edition gives one function.** `onboardingPlan.plan(core)` returns the plan to use. It can
   change the order, remove a step, add one, replace one, move one, add a help card and add a card
   that is not in the count. Its steps say their state and their words from the facts that the core lends
   (`onboardingPlan.steps`), and their components are in `EditionUi.OnboardingCards`.
4. **One reading of the setup.** `readSetup` says which cards a person has and which one is in
   front. The page, the floating agent and MCP read it, so they never disagree. The state comes from
   the data of the project: the core stores only a skip, and a mark when the setup is complete. A
   complete setup never comes back, but when a person takes back a skip.
5. **A person can always go on.** A plan that is wrong is not used: the core uses its own and
   reports the problem. A step of an edition that throws, or gives no answer in three seconds, is
   left out. A help card always has its way back.
6. **The names of the steps stay.** `onboarding_status`, `onboarding_skip_step` and the stored
   skips keep the ids of the steps that existed before. A card settles one or two of them:
   `first_run` is `dashboards`, and `watch` is `alert` and `scorer`.
7. **`checkWelcome` is a rule of a form, not a permission.** It can refuse the creation with a
   message. When it throws, the project is made. The limits of a plan stay in the server's own checks.
8. **The contract changes by addition.**

### Why GitHub cannot come before the project

The core supports both places for a step when the step has them. GitHub has `cards` only:

- The install goes through GitHub and comes back with a signed state that names the project
  (`setup-state.ts`). It proves which member started it, and for which project.
- The result of the step is a repository linked to a project (`project_repositories`). Before the
  project exists there is nothing to link it to.

So a plan that puts `github` in `before` is refused. An edition that wants GitHub first puts it as
the first card, which is the order of the core.

## Consequences

- Each address of the old flow still works: `/onboarding/<project>?step=<id>` goes to the Overview,
  or to the page of the console that does the step.
- A project whose runs Ratel read before this change (`trace_turns_built_through`) does not get the
  setup. The migration 0170 marks it. It keeps the one offer that it had: connect GitHub. A project
  that sent SDK events only gets the cards that it still has to do.
- The setup of a member who is not an admin has no GitHub card. For them the setup can be over
  while an admin still has one card.
- The test trace of the console does not finish the traces card: only a run of the person's agent
  does.
- While the project has no run, the traces card stays in front, also for a person who put it off:
  each later card needs a run.
- An edition's step runs on each read of the setup, so `plan` and `read` must be fast.
