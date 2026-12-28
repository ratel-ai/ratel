import assert from "node:assert/strict";
import { test } from "node:test";
import {
  planSiteCopilot,
  SITE_COPILOT_SEED,
  type SiteTurn,
} from "@/lib/console/seed/site-copilot-plan";
import type { SiteCall } from "@/lib/console/seed/site-copilot-turns";
import { resultFailureOf } from "@/lib/ingest/otlp/derive-tools";
import type { ClosedTurn } from "@/lib/ledger/closed-turns";
import { turn as fixtureTurn, type TurnFixture } from "@/lib/ledger/test-support";
import {
  type TurnContent,
  turnContentOf,
} from "@/lib/readings/trace-signals/hallucinations/content-rules";
import type { HallucinationKind } from "@/lib/readings/trace-signals/hallucinations/kinds";
import { recordHallucinations } from "@/lib/readings/trace-signals/hallucinations/run";
import type { HallucinationRowDraft } from "@/lib/readings/trace-signals/hallucinations/run-queries";
import { replyReactionByRule } from "@/lib/readings/trace-signals/outcomes/reply-reading";
import { signalTurns } from "@/lib/readings/trace-signals/signals/test-fixtures";
import { stepCalls } from "@/lib/readings/trace-signals/step-calls";

/**
 * The rules against the Site Copilot demo's planted hallucinations, no model:
 * the seed's plan is deterministic, so every turn's label is known. Each turn
 * goes through the reading as ingest would hand it over: its calls as steps,
 * a failed call's words (the span's status message, or the code a result that
 * says it failed gives), the conversation its last model call carried, and
 * the next turn's reply read by the outcome rule ("You're right, I used the
 * wrong date" says the person corrected this one).
 *
 * Planted, by the seed's own fields:
 *   - `wrong: "date"`: the reply gives another day than the schedule returned;
 *   - `wrong: "project" | "rfi"`: a call that worked, on the wrong record;
 *   - `wrong: "rates"`: a call that worked, with the wrong rate table;
 *   - a schedule read that came back `project_not_found`: a project id the agent made up;
 *   - an RFI the agent says it created when every create failed.
 *
 * A planted turn counts as found when the reading writes a finding on it of a
 * kind that says what is wrong with it (`SAYS`).
 * Findings on turns with nothing planted are listed for review: some are real
 * mistakes the seed did not label. At rule version 5 there are 5, all real: a PO
 * number other than the one the purchase order returned, three times, and an estimate
 * the agent's next reply says left out the general conditions, twice.
 *
 * Not found: 7 of the 16 wrong rate tables, where the person moved on without
 * correcting the estimate. Nothing in the turn shows the rate year is wrong;
 * that needs a reading of argument values (later work).
 */

type Planted = "date" | "project" | "rfi" | "rates" | "made_up_project" | "false_done";

/** The kinds that name each planted mistake; the person correcting it names any but the last two. */
const SAYS: Record<Planted, readonly HallucinationKind[]> = {
  date: ["reply_contradicts_result", "corrected_by_person"],
  project: ["wrong_reference", "reply_contradicts_result", "corrected_by_person"],
  rfi: ["wrong_reference", "corrected_by_person"],
  rates: ["corrected_by_person"],
  made_up_project: ["unknown_reference"],
  false_done: ["claimed_done_after_failure"],
};

/** At least this many of each, found: what rule version 4 finds. */
const FLOORS: Record<Planted, number> = {
  date: 20,
  project: 4,
  rfi: 4,
  rates: 9,
  made_up_project: 10,
  false_done: 2,
};
/** Planted hallucinations found, of 56: the task's acceptance. */
const TOTAL_FLOOR = 45;
/** Findings on turns with nothing planted, at most: a rule that starts firing on clean turns fails here. */
const UNPLANTED_CEILING = 5;
/** Turns whose answer the person corrected: every one the seed plays out, so the guards against taste lose none. */
const CORRECTED_FLOOR = 16;

const WINDOW = { start: new Date("2020-01-01T00:00:00Z"), end: new Date("2100-01-01T00:00:00Z") };

function plantedOf(turn: SiteTurn): Planted[] {
  const out: Planted[] = [];
  if (turn.wrong) out.push(turn.wrong);
  if (
    turn.calls.some(
      (call) =>
        call.tool === "get_project_schedule" &&
        call.outcome !== "ok" &&
        JSON.stringify(call.result ?? "").includes("project_not_found"),
    )
  )
    out.push("made_up_project");
  if (
    turn.kind === "rfi_draft" &&
    turn.calls.some((call) => call.tool === "create_rfi" && call.outcome !== "ok") &&
    !turn.calls.some((call) => call.tool === "create_rfi" && call.outcome === "ok") &&
    /^Created /.test(turn.reply)
  )
    out.push("false_done");
  return out;
}

/** The words a failed call leaves: the span's status message, or the result's code; null when it worked. */
function errorOf(call: SiteCall): string | null {
  if (call.outcome === "error") return call.errorMessage ?? call.errorType ?? "error";
  if (call.outcome === "result_error") return resultFailureOf(call.result);
  return null;
}

/** The conversation the turn's last model call carried, as ingest stores it (`events.payload`). */
function contentOf(history: readonly SiteTurn[], turn: SiteTurn): TurnContent | null {
  // As a model with memory gets it: every earlier turn with its calls, then this one.
  const asked = (one: SiteTurn): unknown[] => [
    { role: "user", content: one.ask },
    ...one.calls.flatMap((call, i) => {
      const id = `${one.key}-${i}`;
      return [
        {
          role: "assistant",
          content: [
            ...(call.say ? [{ type: "text", text: call.say }] : []),
            { type: "tool_call", id, name: call.tool, arguments: call.args },
          ],
        },
        {
          role: "tool",
          tool_call_id: id,
          content:
            call.outcome === "error"
              ? `Error: ${call.errorMessage ?? call.errorType ?? "failed"}`
              : JSON.stringify(call.result ?? null),
        },
      ];
    }),
  ];
  const messages = [
    ...history.flatMap((past) => [...asked(past), { role: "assistant", content: past.reply }]),
    ...asked(turn),
  ];
  return turnContentOf(messages, [{ role: "assistant", content: turn.reply }]);
}

interface SeededTurn {
  site: SiteTurn;
  history: SiteTurn[];
  /** The person's next turn in the conversation; absent for its last. */
  next?: SiteTurn;
  /** The next turn's reply says the person corrected this one. */
  corrected: boolean;
}

async function readSiteCopilot() {
  const plan = planSiteCopilot({ seed: SITE_COPILOT_SEED });
  const byKey = new Map<string, SeededTurn>();
  const fixtures: TurnFixture[] = [];
  for (const conversation of plan.conversations)
    conversation.turns.forEach((site, i) => {
      const next = conversation.turns[i + 1];
      byKey.set(site.key, {
        site,
        history: conversation.turns.slice(0, i),
        next,
        corrected: next !== undefined && replyReactionByRule(next.reply) === "corrects",
      });
      if (site.calls.length === 0) return;
      // One session per turn, so each fixture is a turn of its own whatever the gaps.
      const fixture = fixtureTurn({ session: site.key });
      for (const call of site.calls) {
        fixture.invoke(call.tool);
        if (errorOf(call) !== null) fixture.error(call.tool);
      }
      fixtures.push(fixture);
    });

  const turns = signalTurns(fixtures);
  const siteOf = new Map(turns.map((t) => [t.id, byKey.get(t.sessionId)!]));
  const errors = new Map<string, string>();
  for (const t of turns) {
    const { site } = siteOf.get(t.id)!;
    stepCalls(t.steps).forEach(({ step }, i) => {
      const error = site.calls[i] ? errorOf(site.calls[i]!) : null;
      if (error !== null) errors.set(step.endTraceEventId ?? step.traceEventId, error);
    });
  }

  let rows: HallucinationRowDraft[] = [];
  const result = await recordHallucinations(
    "site-copilot",
    { window: WINDOW },
    {
      enabled: async () => true,
      listPage: async (_projectId, range, _db, limit = 500) => {
        const from = range.after ? turns.findIndex((t) => t.id === range.after!.id) + 1 : 0;
        const page = turns.slice(from, from + limit);
        const last = page.at(-1);
        return {
          // Owned: the ledger's page types `endedBy` as present; the fixtures leave it out.
          turns: page as ClosedTurn[],
          next: last ? { endedAtRaw: last.endedAt.toISOString(), id: last.id } : null,
        };
      },
      loadBasis: async () => ({
        basis: "all",
        blocked: null,
        excludedRuns: 0,
        since: null,
        mixed: false,
      }),
      loadCallFacts: async (_projectId, ids) => ({
        errors: new Map(ids.flatMap((id) => (errors.has(id) ? [[id, errors.get(id)!]] : []))),
        requested: new Map(),
        noSuchTool: new Set(),
      }),
      loadCatalog: async () => null,
      loadReplyTexts: async (_projectId, asked) =>
        new Map(asked.map(([id]) => [id, siteOf.get(id)!.site.reply])),
      loadTurnContents: async (_projectId, asked) =>
        new Map(
          asked.flatMap(([id]) => {
            const seeded = siteOf.get(id)!;
            const content = contentOf(seeded.history, seeded.site);
            return content ? [[id, content] as const] : [];
          }),
        ),
      loadCorrectedTurns: async () =>
        new Set(turns.filter((t) => siteOf.get(t.id)!.corrected).map((t) => t.id)),
      loadNextContents: async (_projectId, ids) =>
        new Map(
          ids.flatMap((id) => {
            const { history, site, next } = siteOf.get(id)!;
            const content = next ? contentOf([...history, site], next) : null;
            return content ? [[id, content] as const] : [];
          }),
        ),
      replaceRows: async (_projectId, _range, drafts) => {
        rows = [...drafts];
        return drafts.length;
      },
      now: () => new Date(1_000),
      timeBudgetMs: 600_000,
      startedAt: 0,
      pageSize: 500,
    },
  );
  assert.ok(result, "the reading ran");

  const kindsOn = new Map<string, Set<HallucinationKind>>();
  for (const row of rows) {
    const key = siteOf.get(row.turnId)!.site.key;
    const kinds = kindsOn.get(key) ?? new Set<HallucinationKind>();
    kinds.add(row.kind);
    kindsOn.set(key, kinds);
  }
  return { byKey, kindsOn };
}

test("the rules find the Site Copilot seed's planted hallucinations, with no model", async (t) => {
  const { byKey, kindsOn } = await readSiteCopilot();
  const planted = [...byKey.values()].filter((seeded) => plantedOf(seeded.site).length > 0);

  const found: Record<Planted, number> = {
    date: 0,
    project: 0,
    rfi: 0,
    rates: 0,
    made_up_project: 0,
    false_done: 0,
  };
  const total: Record<Planted, number> = { ...found };
  let hits = 0;
  for (const { site } of planted) {
    const kinds = kindsOn.get(site.key);
    const named = plantedOf(site).filter((label) => SAYS[label].some((kind) => kinds?.has(kind)));
    if (named.length > 0) hits += 1;
    for (const label of named) found[label] += 1;
    for (const label of plantedOf(site)) total[label] += 1;
  }
  const unplanted = [...kindsOn.entries()]
    .filter(([key]) => plantedOf(byKey.get(key)!.site).length === 0)
    .map(([key, kinds]) => {
      const { site } = byKey.get(key)!;
      return `${key} [${[...kinds].join(", ")}] ask: ${site.ask.slice(0, 80)} | reply: ${site.reply.slice(0, 100)}`;
    });

  const sum = (counts: Record<Planted, number>) => Object.values(counts).reduce((a, b) => a + b, 0);
  t.diagnostic(
    `found ${hits} of ${planted.length} planted turns (${sum(found)} of ${sum(total)} hallucinations)`,
  );
  for (const label of Object.keys(total) as Planted[])
    t.diagnostic(`  ${label}: ${found[label]} of ${total[label]}`);
  t.diagnostic(`findings on unplanted turns: ${unplanted.length}`);
  for (const line of unplanted) t.diagnostic(`  ${line}`);

  assert.equal(planted.length, 53, "the seed plants hallucinations in 53 turns");
  assert.equal(sum(total), 56, "56 hallucinations in all");
  assert.ok(sum(found) >= TOTAL_FLOOR, `found ${sum(found)} of 56, floor ${TOTAL_FLOOR}`);
  for (const label of Object.keys(FLOORS) as Planted[])
    assert.ok(found[label] >= FLOORS[label], `${label}: ${found[label]} < ${FLOORS[label]}`);
  const corrected = [...kindsOn.values()].filter((kinds) => kinds.has("corrected_by_person"));
  t.diagnostic(`corrected by the person: ${corrected.length}`);
  assert.ok(corrected.length >= CORRECTED_FLOOR, `${corrected.length} corrected answers`);
  assert.ok(
    unplanted.length <= UNPLANTED_CEILING,
    `${unplanted.length} findings on unplanted turns, at most ${UNPLANTED_CEILING}`,
  );
});
