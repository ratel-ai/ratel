# Fix drafts

The drafted text of a fix whose change is a rewrite: a better tool description, or the words
that tell two tools apart. With a ready draft, the eval gate simulates the drafted change
instead of refusing the fix as "nothing to simulate".

| File | What it holds |
|---|---|
| `schema.ts` | `fix_drafts`: one row per draft of a fix (`drafting`, `ready`, `budget_refused`, `failed`), its change, origin, model and spend. |
| `store.ts` | `latestFixDraft`; `reserveFixDraft` (the $0.05 cap reserved against the organization's daily budget, under `lockOrganizationSpend`); `fixDraftSpendSince` (what drafts spent, the budget reader) |
| `resolve.ts` | `resolveFixChange`: the change a fix makes. A ready draft supplies it; a rewrite or tell-apart with no text queues a `draft_fix` job (one per fix while it waits or runs) and answers "being prepared"; with no model key it says so and queues nothing |
| `model.ts` | the draft model: `claude-sonnet-5-5` (`EVAL_GATE_DRAFT_MODEL`) through `platform/model-call`; `null` with no key (the placeholder key is no key); a deterministic stand-in with `EVAL_GATE_MOCK_MODEL=1` outside production |
| `job.ts` | `draftFixJob` (the `draft_fix` handler: the fix's evidence runs into the match-quality analyst prompt, one model call, the proposals become patches) and `enqueueProjectFixDrafts` |
| `ability-draft.ts`, `ability-job.ts` | the tool of a "Build a tool to …" fix: its definition from one model call, or the name of a tool that already does the request (one the agent has, or one drafted for another request), and then there is nothing to test. That answer holds until the agent's tools change or 5 more sessions are refused (`Fix.recheck`): then the next draft asks again |
| `register.ts` | the `draft_fix` registration, and the fills of `evalGateSeams.resolveChange` and `.spendSince`, and of `computeSeams.enqueueFixDrafts` (a completed signal run queues drafts for the new fixes), when the module loads |

The table comes with `jobs_draft_fix_pending_idx` on `jobs` (`lib/jobs/schema.ts`): at most one
queued or running `draft_fix` job per fix.

**Owned (ADR-0004).** Every file. The gate reads `env`; the core has no `organizations` table, so the budget lock
is an advisory lock (`eval-gate/store.ts#lockOrganizationSpend`); `model-call` has no `payer`.
With no model key (or the placeholder key), nothing is queued, reserved, written or sent.
`job.integration.test.ts` adds the no-key, stand-in, seam and index cases.
