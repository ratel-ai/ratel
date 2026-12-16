import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agentCards } from "@/lib/agents/schema";
import { projects } from "@/lib/platform/projects/schema";

/**
 * The requests of a fix to a person (RTL-2302, `fixRequests`): one row each time a fix needs a
 * person to decide something. `fix_id` is the Fix model's composite id (`issue:<id>`, `craft:<id>`,
 * …), so it is text and not a foreign key, as in the other fix tables. `fix_key` is the content key
 * of the fix when the request opened (`key.ts`): a request whose key moved is obsolete.
 *
 * A ready fix that Ratel applies asks for an approval (`approve`). Any other ready fix asks the
 * person to hand it to their own coding agent (`handoff`, resolved as `handed_off` with who and
 * when). A blocked fix asks for input (`input`).
 *
 * A request is `open` until a person decides it (`resolved`, with its `outcome`) or the fix moves
 * on (`closed`, with its `close_reason`). Resolved and closed rows stay: they are the decision
 * history of the fix. The partial unique index keeps one open request per fix and decision, so
 * retries and repeated analysis never open a second one.
 */
export const fixRequests = pgTable(
  "fix_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    fixId: text("fix_id").notNull(),
    // "approve" | "input" | "handoff"
    decision: text("decision").notNull(),
    fixKey: text("fix_key").notNull(),
    // "open" | "resolved" | "closed"
    status: text("status").notNull().default("open"),
    // "obsolete" | "fix_left_review" | "withdrawn", once closed
    closeReason: text("close_reason"),
    // "approved" | "rejected" | "input_given" | "handed_off", once resolved
    outcome: text("outcome"),
    /** The linked card on Overview; null until it is posted, or after it is deleted. */
    cardId: uuid("card_id").references(() => agentCards.id, { onDelete: "set null" }),
    /** What the person must decide, in one sentence. */
    question: text("question").notNull(),
    /** The facts the request stands on: `[{ label, value? }]`. */
    evidence: jsonb("evidence").notNull().default(sql`'[]'::jsonb`),
    /** What the person answered to an `input` request. */
    input: text("input"),
    decidedBy: text("decided_by"),
    decidedByName: text("decided_by_name"),
    // "ui" | "mcp" | "slack"
    decidedVia: text("decided_via"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("fix_requests_project_fix_idx").on(t.projectId, t.fixId, t.createdAt),
    uniqueIndex("fix_requests_open_idx")
      .on(t.projectId, t.fixId, t.decision)
      .where(sql`${t.status} = 'open'`),
    index("fix_requests_card_idx").on(t.cardId),
    check("fix_requests_decision_check", sql`${t.decision} in ('approve', 'input', 'handoff')`),
    check("fix_requests_status_check", sql`${t.status} in ('open', 'resolved', 'closed')`),
    check(
      "fix_requests_close_reason_check",
      sql`${t.closeReason} is null or ${t.closeReason} in ('obsolete', 'fix_left_review', 'withdrawn')`,
    ),
    check(
      "fix_requests_outcome_check",
      sql`${t.outcome} is null or ${t.outcome} in ('approved', 'rejected', 'input_given', 'handed_off')`,
    ),
    check(
      "fix_requests_decided_via_check",
      sql`${t.decidedVia} is null or ${t.decidedVia} in ('ui', 'mcp', 'slack')`,
    ),
  ],
);

export type FixRequestRow = typeof fixRequests.$inferSelect;
export type NewFixRequestRow = typeof fixRequests.$inferInsert;
