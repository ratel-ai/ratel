import { and, eq } from "drizzle-orm";
import { type CardState, type CardStatus, transition } from "@/lib/agents/cards/domain";
import { toCard } from "@/lib/agents/cards/store";
import type { Card } from "@/lib/agents/cards/types";
import { agentCards, agentCardUserStates } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
import type { CatalogPublisher } from "@/lib/views/prompt-edits/apply";
import { type FixRequestRow, fixRequests } from "./schema";

/**
 * One decision on a fix's request (RTL-2302), the same from every surface: the fix's panel, MCP
 * and the card. It locks the request row, so the first decision wins and a second one answers
 * `conflict` with who decided first. A request whose fix moved since it opened answers `stale`:
 * the person decided on another version of the fix. Approve and input need the current version;
 * a rejection always stands.
 *
 * In the same transaction it resolves the linked card when the card is still open, so the card
 * shows who decided and where.
 *
 * The approval of a tested Catalog prompt edit publishes its candidate ("Approve & publish"): the
 * caller must say so (`publish: true`), so a plain approval never publishes and a publish never
 * happens without that act. The publish runs in the same transaction, after the request's lock and
 * the stale checks: on a refusal or an error nothing changes, and the request and its card stay
 * open. A retry of the same person after the publish answers the same version. A card that a member is accepting now (`applying`) is the card's
 * own path: its call ran this decision as the Project Agent, the card's accept names the person,
 * and the card ends `resolved` or `failed` by itself. Dismiss and "Not now" on a card are a
 * member's own list and never reach the request.
 */

export type DecideOutcome = "approved" | "rejected" | "input_given" | "handed_off";
export type DecideSurface = "ui" | "mcp" | "slack";

export const DECIDE_OUTCOMES: readonly DecideOutcome[] = [
  "approved",
  "rejected",
  "input_given",
  "handed_off",
];

export const MAX_INPUT_LENGTH = 4_000;

export type DecideInput = {
  projectId: string;
  requestId: string;
  outcome: DecideOutcome;
  /** What the person gives to an `input` request. */
  input?: string;
  /** The fix key the person read; another key now answers `stale`. */
  expectedKey?: string;
  /**
   * The person's explicit "Approve & publish": an approval of a Catalog prompt edit publishes its
   * tested candidate, and it needs this. Any other request refuses it.
   */
  publish?: boolean;
  actor: { id: string; name: string | null; projectAgent?: boolean };
  via: DecideSurface;
};

export type DecideError = "not_found" | "invalid" | "conflict" | "stale" | "forbidden";

/** The version that an "Approve & publish" made live. */
export type PublishedVersion = { promptId: string; promptName: string; version: number };

export type DecideResult =
  | { ok: true; request: FixRequestRow; published?: PublishedVersion }
  | { ok: false; error: DecideError; message: string };

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type DecideDeps = {
  db: Db;
  /** The fix's content key now (`inputs.ts`); null when it cannot be read (no stale check). */
  currentKey(projectId: string, fixId: string): Promise<string | null>;
  /** Why this actor may not decide the request, or null (`cards/rights.ts`). Absent: allowed. */
  refusal?(request: FixRequestRow): Promise<string | null>;
  /** Publishes a Catalog prompt edit's candidate on its approval (`views/prompt-edits/apply.ts`). */
  publisher: CatalogPublisher;
  /** After the decision: the changed card reaches its Slack message. */
  afterCardChange?(card: Card): Promise<void>;
  now(): Date;
};

/**
 * The answers of each request. A hand-off has one: the person hands the fix to their coding agent.
 * To leave it, the person dismisses its card or defers it (their own list) or archives the fix.
 */
const OUTCOMES_OF: Record<string, readonly DecideOutcome[]> = {
  approve: ["approved", "rejected"],
  input: ["input_given", "rejected"],
  handoff: ["handed_off"],
};

export async function decideFixRequest(
  input: DecideInput,
  deps: DecideDeps,
): Promise<DecideResult> {
  if (!DECIDE_OUTCOMES.includes(input.outcome))
    return invalid("Pick approved, rejected, input_given or handed_off.");
  const text = typeof input.input === "string" ? input.input.trim() : "";
  if (text.length > MAX_INPUT_LENGTH)
    return invalid(`The input can have ${MAX_INPUT_LENGTH} characters.`);
  if (input.outcome === "input_given" && !text)
    return invalid("Write the input that the fix needs.");

  const [found] = await deps.db
    .select()
    .from(fixRequests)
    .where(and(eq(fixRequests.id, input.requestId), eq(fixRequests.projectId, input.projectId)));
  if (!found) return { ok: false, error: "not_found", message: "This request does not exist." };
  if (!OUTCOMES_OF[found.decision]?.includes(input.outcome)) {
    return invalid(
      `A request to ${found.decision} takes ${OUTCOMES_OF[found.decision]?.join(" or ")}.`,
    );
  }
  const refused = deps.refusal ? await deps.refusal(found) : null;
  if (refused) return { ok: false, error: "forbidden", message: refused };
  const target =
    input.outcome === "approved" && found.decision === "approve"
      ? await deps.publisher.target(input.projectId, found.fixId)
      : null;
  if (target && input.publish !== true) {
    const message = `Approving this fix publishes ${target.promptName} as v${target.nextVersion}. Use Approve & publish, or reject it.`;
    // A card posted before Approve & publish: it is out of date, and the reconcile posts a new one.
    return input.actor.projectAgent
      ? { ok: false, error: "stale", message: `This card is out of date. ${message}` }
      : invalid(message);
  }
  if (!target && input.publish === true) {
    return invalid(
      "Only the approval of a tested Catalog prompt edit publishes. Leave out publish.",
    );
  }
  // A rejection stands on any version: only approve and input need the fix as it is now.
  const currentKey =
    input.outcome === "rejected" ? null : await deps.currentKey(input.projectId, found.fixId);
  // A publish needs the fix as it is now: with no key read, nothing goes live unchecked.
  if (target && currentKey === null) {
    return {
      ok: false,
      error: "conflict",
      message: "The fix could not be read now, so nothing was published. Try again.",
    };
  }

  const done = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(fixRequests)
      .where(eq(fixRequests.id, found.id))
      .for("update");
    if (row?.status !== "open") {
      const now = target ? await deps.publisher.target(input.projectId, found.fixId, tx) : null;
      const published = now?.publishedVersion
        ? { promptId: now.promptId, promptName: now.promptName, version: now.publishedVersion }
        : null;
      // A retry of the same person's Approve & publish: the same version, never a second one.
      if (
        published &&
        row?.status === "resolved" &&
        row.outcome === "approved" &&
        row.decidedBy === input.actor.id &&
        !input.actor.projectAgent
      ) {
        return { result: { ok: true as const, request: row, published }, card: null };
      }
      return { result: conflict(row ?? found, published), card: null };
    }
    const stale =
      input.outcome !== "rejected" &&
      ((input.expectedKey !== undefined && input.expectedKey !== row.fixKey) ||
        (currentKey !== null && currentKey !== row.fixKey));
    if (stale) {
      return {
        result: {
          ok: false as const,
          error: "stale" as const,
          message:
            "This fix changed since the request opened. Read it again: a new request opens if it still needs you.",
        },
        card: null,
      };
    }
    const at = deps.now();
    const linked = row.cardId ? await lockCard(tx, row.cardId) : null;
    let decider = { id: input.actor.id, name: input.actor.name, via: input.via };
    let card: Card | null = null;
    if (linked?.status === "applying") {
      if (!input.actor.projectAgent || !linked.resolvedBy) {
        return {
          result: {
            ok: false as const,
            error: "conflict" as const,
            message: "A member is accepting this request's card now. Wait for its result.",
          },
          card: null,
        };
      }
      // The card's own accept: the person who accepted it decided.
      decider = {
        id: linked.resolvedBy,
        name: linked.resolvedByName,
        via: (linked.resolvedVia as DecideSurface | null) ?? "ui",
      };
    } else if (input.actor.projectAgent) {
      // A request is a person's decision: the agent reaches it only through a member's accept.
      return {
        result: {
          ok: false as const,
          error: "forbidden" as const,
          message:
            "A member decides a fix's request: accept its card, or decide on the fix's panel.",
        },
        card: null,
      };
    }
    // Approve & publish: the candidate goes live before anything is resolved. A refusal writes
    // nothing; an error rolls the whole decision back.
    let published: PublishedVersion | undefined;
    if (target) {
      const done = await deps.publisher.publish(tx, {
        projectId: input.projectId,
        fixId: row.fixId,
        actor: decider.id,
      });
      if (!done.ok) {
        return {
          result: { ok: false as const, error: done.error, message: done.message },
          card: null,
        };
      }
      published = { promptId: done.promptId, promptName: done.promptName, version: done.version };
    }
    if (linked?.status === "open") {
      card = await resolveCard(tx, linked, input.outcome, { ...decider, at }, row.id, published);
    }
    const [updated] = await tx
      .update(fixRequests)
      .set({
        status: "resolved",
        outcome: input.outcome,
        input: text || null,
        decidedBy: decider.id,
        decidedByName: decider.name,
        decidedVia: decider.via,
        decidedAt: at,
      })
      .where(and(eq(fixRequests.id, row.id), eq(fixRequests.status, "open")))
      .returning();
    return {
      result: {
        ok: true as const,
        request: updated as FixRequestRow,
        ...(published ? { published } : {}),
      },
      card,
    };
  });
  if (done.card) await deps.afterCardChange?.(done.card);
  return done.result;
}

/**
 * The open request of a card that a member rejected: rejected too, by the same member. A hand-off
 * has nothing to reject (its card offers no Reject, `memberActions`): its request stays open (null).
 */
export async function rejectRequestOfCard(
  card: Pick<Card, "id" | "projectId" | "resolvedBy" | "resolvedByName" | "resolvedVia">,
  deps: DecideDeps,
): Promise<DecideResult | null> {
  const [row] = await deps.db
    .select({ id: fixRequests.id, decision: fixRequests.decision })
    .from(fixRequests)
    .where(
      and(
        eq(fixRequests.projectId, card.projectId),
        eq(fixRequests.cardId, card.id),
        eq(fixRequests.status, "open"),
      ),
    );
  if (!row || !card.resolvedBy || row.decision === "handoff") return null;
  return decideFixRequest(
    {
      projectId: card.projectId,
      requestId: row.id,
      outcome: "rejected",
      actor: { id: card.resolvedBy, name: card.resolvedByName },
      via: card.resolvedVia ?? "ui",
    },
    deps,
  );
}

type CardRow = typeof agentCards.$inferSelect;

async function lockCard(tx: Tx, cardId: string): Promise<CardRow | null> {
  const [row] = await tx.select().from(agentCards).where(eq(agentCards.id, cardId)).for("update");
  return row ?? null;
}

/** An open card resolved as the request was: accepted (then applied) or rejected. */
async function resolveCard(
  tx: Tx,
  row: CardRow,
  outcome: DecideOutcome,
  actor: { id: string; name: string | null; via: DecideSurface; at: Date },
  requestId: string,
  published?: PublishedVersion,
): Promise<Card | null> {
  const state: CardState = {
    kind: row.kind as CardState["kind"],
    status: row.status as CardStatus,
    outcome: null,
    resolution: null,
  };
  const event = { by: actor.id, name: actor.name, via: actor.via, at: actor.at };
  const next = settle(state, outcome, event);
  if (!next) return null;
  const [updated] = await tx
    .update(agentCards)
    .set({
      status: next.status,
      outcome: next.outcome,
      resolvedBy: actor.id,
      resolvedByName: actor.name,
      resolvedVia: actor.via,
      resolvedAt: actor.at,
      ...(outcome === "rejected"
        ? {}
        : { result: { fixRequestId: requestId, outcome, ...(published ? { published } : {}) } }),
      updatedAt: actor.at,
    })
    .where(and(eq(agentCards.id, row.id), eq(agentCards.status, "open")))
    .returning();
  if (!updated) return null;
  await tx
    .insert(agentCardUserStates)
    .values({ cardId: row.id, userId: actor.id, status: "resolved_by_me", deferredUntil: null })
    .onConflictDoUpdate({
      target: [agentCardUserStates.cardId, agentCardUserStates.userId],
      set: { status: "resolved_by_me", deferredUntil: null, updatedAt: actor.at },
    });
  return toCard(updated);
}

/** The card's state once the request is decided: a notification is acked, a proposal resolved. */
function settle(
  state: CardState,
  outcome: DecideOutcome,
  event: { by: string; name: string | null; via: DecideSurface; at: Date },
): CardState | null {
  if (state.kind === "notification") {
    const acked = transition(state, { type: "ack", ...event });
    return acked.ok ? acked.state : null;
  }
  const first = transition(state, { type: outcome === "rejected" ? "reject" : "accept", ...event });
  if (!first.ok) return null;
  if (outcome === "rejected") return first.state;
  const applied = transition(first.state, { type: "applied" });
  return applied.ok ? applied.state : null;
}

function conflict(row: FixRequestRow, published?: PublishedVersion | null): DecideResult {
  if (row.status === "resolved") {
    const who = row.decidedByName ?? row.decidedBy ?? "someone";
    const where =
      row.decidedVia === "mcp"
        ? "through MCP"
        : row.decidedVia === "slack"
          ? "in Slack"
          : "in the console";
    return {
      ok: false,
      error: "conflict",
      message: `Already decided by ${who}: ${row.outcome?.replace("_", " ")} ${where} at ${row.decidedAt?.toISOString() ?? "an earlier time"}.${published ? ` Published as v${published.version}.` : ""}`,
    };
  }
  return {
    ok: false,
    error: "conflict",
    message: "This request is closed: the fix moved on. Read the fix again.",
  };
}

function invalid(message: string): DecideResult {
  return { ok: false, error: "invalid", message };
}
