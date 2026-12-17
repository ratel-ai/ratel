import { and, eq } from "drizzle-orm";
import { agentCards } from "@/lib/agents/schema";
import type { AgentCardInput, AgentCardsPort } from "@/lib/contracts/agent-cards";
import type { getDb } from "@/lib/platform/db/client";
import { type PublishTarget, publishTargetOf } from "@/lib/views/fix-requests/handoff";
import type { PromptTestSubject } from "@/lib/views/fix-tests/start";
import type { Fix } from "@/lib/views/fixes/types";
import { type FixState, loadFixFacts, stateOf, type TestsLoader } from "./inputs";
import { type FixRequestRow, fixRequests } from "./schema";
import {
  type ReadyDecision,
  type RequestDecision,
  type RequestNeed,
  readyDecisionOf,
  requestNeed,
} from "./stage";

/**
 * Brings the requests of a project in line with its fixes (RTL-2302), the job
 * `reconcile_fix_requests`. For each open fix it reads the stage (`stage.ts`):
 *
 * - `ready` or `blocked`, with no request yet on the fix as it is now: one request opens and one
 *   card is posted, as the Project Agent's (`AgentCardsPort.post`: no daily cap holds it back),
 *   with the dedupe key `fix:<id>:<decision>`, a `fix` visual and the call `decide_fix_request`.
 *   A ready fix that Ratel applies asks for an approval; any other asks for a hand-off to the
 *   person's coding agent (`readyDecisionOf`), and its card asks no approval.
 *   A request that a person already decided on this version is not asked again.
 * - an open request whose fix moved (another key) closes as `obsolete`; the new request's card
 *   supersedes its card under the same dedupe key.
 * - an open request whose fix no longer needs it (testing again, applying, handed off, shipped) or
 *   left the open list (archived, gone) closes as `fix_left_review` and its card expires.
 *
 * Before that, it starts the sandbox test of each prompt edit that can be tested (RTL-2304,
 * `autoTest`): the stage of a tested fix follows its test, so it asks a person only when the test
 * passes every gate (approve) or when a person must act (input).
 *
 * Idempotent: the partial unique index keeps one open request per fix and decision, each close is
 * conditional on `open`, and a request without a card, or whose card failed, gets one on the next
 * run. Fixes of a source
 * that could not be read are left as they are.
 */

export type ReconcileDeps = {
  db: Db;
  /** The open fixes and the sources that could not be read. */
  loadFixes(projectId: string): Promise<{ open: Fix[]; failed: readonly string[] }>;
  cards: Pick<AgentCardsPort, "post" | "expire">;
  now(): Date;
  /**
   * Starts the sandbox test of each fix that can be tested and has none for its key (RTL-2304).
   * A test never publishes or approves: only a test that passes every gate opens a request.
   */
  autoTest?(projectId: string, subjects: ReadonlyMap<string, PromptTestSubject>): Promise<unknown>;
  /** Reads the fix tests; the database's by default. */
  tests?: TestsLoader;
  /** What a ready fix asks; `readyDecisionOf` its source by default. */
  readyDecision?(fix: Fix): ReadyDecision;
};

export type ReconcileReport = { opened: number; closed: number; posted: number };

type Db = ReturnType<typeof getDb>;

/** What the fix asks of a person, and what its approval publishes. */
type Need = RequestNeed & { publishes?: PublishTarget };

const SEVERITY = { approve: "medium", input: "medium", handoff: "medium" } as const;

export async function reconcileFixRequests(
  projectId: string,
  deps: ReconcileDeps,
): Promise<ReconcileReport> {
  const report: ReconcileReport = { opened: 0, closed: 0, posted: 0 };
  const options = deps.tests ? { tests: deps.tests } : {};
  if (deps.autoTest) {
    const { testable } = await loadFixFacts(projectId, deps.db, options);
    await deps.autoTest(projectId, testable);
  }
  const [{ open, failed }, facts] = await Promise.all([
    deps.loadFixes(projectId),
    loadFixFacts(projectId, deps.db, options),
  ]);
  const seen = new Set<string>();
  for (const fix of open) {
    seen.add(fix.id);
    await reconcileFix(projectId, fix, stateOf(fix, facts), deps, report);
  }
  // The open requests of fixes that left the open list: archived or gone.
  for (const [fixId, rows] of facts.requests) {
    if (seen.has(fixId) || failed.includes(sourceOf(fixId))) continue;
    for (const row of rows.filter((entry) => entry.status === "open")) {
      if (await close(deps, row, "fix_left_review")) report.closed += 1;
    }
  }
  return report;
}

async function reconcileFix(
  projectId: string,
  fix: Fix,
  state: FixState,
  deps: ReconcileDeps,
  report: ReconcileReport,
): Promise<void> {
  const ready = deps.readyDecision ? deps.readyDecision(fix) : readyDecisionOf(fix.source);
  const need = publishing(requestNeed(state, ready), fix);
  let current: FixRequestRow | null = null;
  // The cards of obsolete requests: the new request's card supersedes them, else they expire.
  const obsolete: FixRequestRow[] = [];
  for (const row of state.open) {
    if (!need || need.decision !== row.decision) {
      if (await close(deps, row, "fix_left_review")) report.closed += 1;
    } else if (row.fixKey !== state.key) {
      if (await close(deps, row, "obsolete", { keepCard: true })) {
        report.closed += 1;
        obsolete.push(row);
      }
    } else {
      current = row;
    }
  }
  const posted = need
    ? await ensureRequest(projectId, fix, state, need, current, deps, report)
    : false;
  if (!posted) for (const row of obsolete) await expireCard(deps, row);
}

/** The open request of the fix as it is now, with its card; true when a new card was posted. */
async function ensureRequest(
  projectId: string,
  fix: Fix,
  state: FixState,
  need: Need,
  open: FixRequestRow | null,
  deps: ReconcileDeps,
  report: ReconcileReport,
): Promise<boolean> {
  let current = open;
  if (!current) {
    const decided = state.history.some(
      (row) =>
        row.decision === need.decision &&
        row.status === "resolved" &&
        row.fixKey === state.key &&
        // An approval from before Approve & publish published nothing: it is asked again.
        !(need.publishes && row.outcome === "approved"),
    );
    if (decided) return false;
    const evidence = evidenceOf(fix, state);
    const [inserted] = await deps.db
      .insert(fixRequests)
      .values({
        projectId,
        fixId: fix.id,
        decision: need.decision,
        fixKey: state.key,
        question: need.question,
        evidence,
      })
      .onConflictDoNothing()
      .returning();
    if (!inserted) return false;
    report.opened += 1;
    current = inserted;
  }
  // An Approve & publish request whose card failed (a publish refused as stale, say), or whose card
  // is from before Approve & publish, gets a new card: it stays actionable where the person decides.
  if (current.cardId && !(need.publishes && (await cardOutOfDate(deps.db, current.cardId)))) {
    return false;
  }
  const posted = await deps.cards.post(cardOf(projectId, fix, current, need));
  // Left without a card: the next run posts it. A member can still decide on the fix's panel.
  if (!posted.ok) return false;
  report.posted += 1;
  await deps.db
    .update(fixRequests)
    .set({ cardId: posted.card.id })
    .where(and(eq(fixRequests.id, current.id), eq(fixRequests.status, "open")));
  return true;
}

/** A failed card, or an open one whose call does not say that it publishes. */
async function cardOutOfDate(db: Db, cardId: string): Promise<boolean> {
  const [row] = await db
    .select({ status: agentCards.status, action: agentCards.action })
    .from(agentCards)
    .where(eq(agentCards.id, cardId));
  if (row?.status === "failed") return true;
  const params = (row?.action as { params?: Record<string, unknown> } | null)?.params;
  return row?.status === "open" && params?.publish !== true;
}

/** Close an open request; false when a person decided it first. Its card expires unless kept. */
async function close(
  deps: ReconcileDeps,
  row: FixRequestRow,
  reason: "obsolete" | "fix_left_review",
  options: { keepCard?: boolean } = {},
): Promise<boolean> {
  const [closed] = await deps.db
    .update(fixRequests)
    .set({ status: "closed", closeReason: reason, closedAt: deps.now() })
    .where(and(eq(fixRequests.id, row.id), eq(fixRequests.status, "open")))
    .returning({ id: fixRequests.id });
  if (!closed) return false;
  if (!options.keepCard) await expireCard(deps, row);
  return true;
}

/** A card that is resolved, applying or gone already stays as it is. */
async function expireCard(deps: ReconcileDeps, row: FixRequestRow): Promise<void> {
  if (row.cardId) await deps.cards.expire(row.projectId, row.cardId);
}

/** What the request and its card stand on: the fix, its stage and what the evals said. */
function evidenceOf(
  fix: Fix,
  state: Pick<FixState, "stage" | "attention" | "test">,
): { label: string; value?: string }[] {
  const evidence: { label: string; value?: string }[] = [
    { label: "Fix", value: clip(fix.kindLabel, 200) },
  ];
  if (state.test?.state === "done" && state.test.method) {
    const { method, changed, coverage } = state.test;
    evidence.push({
      label: "Sandbox test",
      value: clip(
        `${method.evalName ?? "eval"}: ${method.baseline.label} vs ${method.candidate.label}, ${coverage.compared} cases, ${changed.fixed.length} fixed, ${changed.regressed.length} regressed`,
        200,
      ),
    });
  } else if (state.stage === "ready") {
    evidence.push({ label: "Eval on past runs", value: "better, with no regression" });
  }
  for (const item of state.attention) evidence.push({ label: clip(item.text, 200) });
  if (fix.why) evidence.push({ label: clip(fix.why, 200) });
  return evidence.slice(0, 8);
}

/**
 * The approval of a tested Catalog prompt edit publishes its candidate: the request asks for
 * "Approve & publish" with the version it makes, and its card's call says `publish: true`.
 */
function publishing(need: RequestNeed | null, fix: Fix): Need | null {
  if (need?.decision !== "approve") return need;
  const target = publishTargetOf(fix);
  if (!target) return need;
  return {
    ...need,
    question: `The sandbox test says this prompt edit is better. Approve & publish it as ${target.promptName} v${target.nextVersion}, or reject it.`,
    publishes: target,
  };
}

function cardOf(projectId: string, fix: Fix, request: FixRequestRow, need: Need): AgentCardInput {
  const { decision } = need;
  const name = fix.title || fix.short;
  const words = need.publishes ? publishWords(need.publishes) : CARD_WORDS[decision];
  // Input is written on the fix's panel: its card says so and holds no call to accept.
  const call =
    decision === "input"
      ? { kind: "notification" as const }
      : {
          kind: "proposal" as const,
          action: {
            operationId: "decide_fix_request",
            params: {
              requestId: request.id,
              outcome: decision === "approve" ? "approved" : "handed_off",
              ...(need.publishes ? { publish: true } : {}),
            },
          },
        };
  return {
    projectId,
    ...call,
    severity: SEVERITY[decision],
    title: clip(`${words.title}: ${name}`, 120),
    summary: clip(`${request.question} ${words.next}`, 600),
    ...(fix.why ? { why: clip(fix.why, 600) } : {}),
    evidence: (request.evidence as { label: string; value?: string }[]) ?? [],
    visual: [{ type: "fix", fixId: fix.id }],
    dedupeKey: clip(`fix:${fix.id}:${decision}`, 200),
  };
}

/** The title and the next step of each request's card. */
const CARD_WORDS: Record<RequestDecision, { title: string; next: string }> = {
  approve: {
    title: "Approve fix",
    next: "Review the fix to read the change and its eval, then approve or reject it.",
  },
  handoff: {
    title: "Hand off fix",
    next: "Review the fix to read the change and its eval, then copy its prompt for your coding agent.",
  },
  input: { title: "Fix needs input", next: "Review the fix and give what is missing." },
};

/** The title and the next step of an "Approve & publish" card. */
function publishWords(target: PublishTarget): { title: string; next: string } {
  return {
    title: "Approve & publish fix",
    next: `Review the change and its test. Approve & publish makes it live as v${target.nextVersion}; Restore brings the old version back.`,
  };
}

/** The source of a fix id: `craft`, `issue`, `rewrite`, `intent` or `session`. */
function sourceOf(fixId: string): string {
  return fixId.split(":", 1)[0] ?? "";
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
