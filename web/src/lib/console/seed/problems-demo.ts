import { createHash } from "node:crypto";
import type { ProblemEventRow, ProblemKind } from "@/lib/readings/trace-problems/types";
import { mulberry32, type Rng } from "./site-copilot-rng";

/**
 * The session issues demo: two weeks of a support-desk agent ("Harbor Desk",
 * all of it made up) where every issue Agent health's Session issues page
 * detects is planted on purpose and labelled, next to clean sessions and
 * look-alikes that must stay quiet. The shapes follow what a production
 * agent's traces hold (bare error codes, an upstream outage hitting several
 * sessions within minutes, one tool called many times in a row, a whole
 * document sent again on every edit), with none of its data.
 *
 * Deterministic: a seeded PRNG and ids derived from the session and position,
 * so a rerun writes the same rows. `scripts/seed-problems-demo.mts` stores
 * them; `lib/trace-problems/mock.test.ts` scores the detectors against the
 * labels.
 *
 * Planted, each in its own sessions:
 * - retried while failing: `issue_refund` fails four times with the bare code
 *   `validation_failed` and the agent gives up; `update_ticket` fails three
 *   times with a message that names the field, then works;
 * - an error in several sessions at once: `get_order` answers 503 in six
 *   sessions within four minutes, and again in three sessions five days later;
 * - repeated call: `get_order` six times with the same arguments (OTel lane,
 *   by argument hash); `add_note` eight times in a row (SDK lane);
 * - going in circles: `get_ticket` then `update_ticket`, four times over;
 * - slow call: `export_report` taking 45 to 120 seconds; one `search_kb` call
 *   thirty times its usual 300 ms;
 * - large arguments: `update_article` sent three times at 250 KB;
 * - searches in a row: four before a call, and five the session ends on;
 * - guessed tool name: the agent asks for `get_customer`, `find_customer` runs.
 *
 * Look-alikes that must not fire: three pages of `list_tickets`, five notes
 * minutes apart, two searches before a call, an export that is slow but
 * usual, a 60 KB article, a tool sequence that never repeats in order, a tool
 * asked for by its own name, one error per session all week (a group, never a
 * burst), and a single error fixed on the next call.
 *
 * About two sessions in three also send their model calls (priced), so cost
 * can be ordered; the rest send none and have no cost.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const MODEL = "claude-sonnet-5";
const SEED = 0x70726f62;
/** The share of sessions that send their model calls. */
const PRICED_SHARE = 0.66;

export const PROBLEMS_DEMO_SLUG = "problems-demo";
export const PROBLEMS_DEMO_NAME = "Harbor Desk (session issues demo)";
export const PROBLEMS_DEMO_SOURCE = "harbor-desk";
export const PROBLEMS_DEMO_DAYS = 14;

/** One `trace_events` row of the demo, before it has a project. */
export interface ProblemsDemoEvent {
  /** Stable within the demo: the session and the event's position in it. */
  key: string;
  type: string;
  sessionId: string;
  at: number;
  ingestSource: "runtime" | "otlp";
  invocationId: string | null;
  toolId: string | null;
  query: string | null;
  tookMs: number | null;
  error: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  payload: Record<string, unknown>;
}

/** An issue a session was built to show. */
export interface PlantedProblem {
  kind: ProblemKind;
  /** The tool, or the tools in order, the issue is about; `search` for searches. */
  subject: string;
}

/** One session of the demo and what the detectors must, and must not, say about it. */
export interface ProblemsDemoSession {
  sessionId: string;
  /** The scenario it was written from. */
  plan: string;
  /** Everything that must be found in it; nothing else may be. */
  planted: readonly PlantedProblem[];
  /** For a look-alike: the kind it resembles and must not report. */
  lookAlikeOf: ProblemKind | null;
  /** Whether it sends its model calls. */
  priced: boolean;
}

export interface ProblemsDemo {
  events: ProblemsDemoEvent[];
  sessions: ProblemsDemoSession[];
}

interface CallOptions {
  ms?: number;
  error?: string;
  bytes?: number;
  /** Argument hash: the call is written as the OTel lane writes it, one row. */
  hash?: string;
  /** The name the agent asked for, when another tool ran. */
  requested?: string;
  /** Pause before the call. */
  gapMs?: number;
}

/** Writes one session's events in order, moving its own clock. */
class SessionWriter {
  readonly events: ProblemsDemoEvent[] = [];
  private clock: number;
  private steps = 0;
  private contextTokens = 3_200;

  constructor(
    readonly id: string,
    startAt: number,
    private readonly priced: boolean,
  ) {
    this.clock = startAt;
  }

  private push(event: Omit<ProblemsDemoEvent, "key" | "sessionId">): void {
    this.events.push({ ...event, key: `${this.id}:${this.events.length}`, sessionId: this.id });
  }

  /** The model round trip that decides the next step, in sessions that send their model calls. */
  private think(outputTokens: number): void {
    if (!this.priced) return;
    this.push({
      type: "otlp_model_call",
      at: this.clock,
      ingestSource: "otlp",
      invocationId: null,
      toolId: null,
      query: null,
      tookMs: 900,
      error: null,
      inputTokens: this.contextTokens,
      outputTokens,
      payload: { type: "otlp_model_call", derived_from: "otlp", model: MODEL },
    });
    this.contextTokens += outputTokens + 380;
    this.clock += 900;
  }

  search(query: string, gapMs = 1_200): this {
    this.clock += gapMs;
    this.think(40);
    this.push({
      type: "search",
      at: this.clock,
      ingestSource: "runtime",
      invocationId: null,
      toolId: null,
      query,
      tookMs: 6,
      error: null,
      inputTokens: null,
      outputTokens: null,
      payload: {
        v: 2,
        type: "search",
        query,
        top_k: 5,
        origin: "agent",
        source_id: PROBLEMS_DEMO_SOURCE,
        session_id: this.id,
        ts: this.clock,
      },
    });
    this.clock += 6;
    return this;
  }

  call(toolId: string, options: CallOptions = {}): this {
    const { ms = 140, error, bytes = 90, hash, requested, gapMs = 1_500 } = options;
    this.clock += gapMs;
    this.think(60 + Math.round(bytes / 4));
    this.steps += 1;
    const invocationId = `${this.id}-call-${this.steps}`;
    const startAt = this.clock;
    const outcome = error === undefined ? "invoke_end" : "invoke_error";
    if (hash !== undefined) {
      // The OTel lane writes one row per call, at the call's start, with a hash of the arguments and no size.
      this.push({
        type: outcome,
        at: startAt,
        ingestSource: "otlp",
        invocationId,
        toolId,
        query: null,
        tookMs: ms,
        error: error ?? null,
        inputTokens: null,
        outputTokens: null,
        payload: {
          type: outcome,
          tool_id: toolId,
          derived_from: "otlp",
          dialect: "gen_ai",
          has_session: true,
          arg_hash: hash,
          took_ms: ms,
          ...(error ? { error_type: error } : {}),
        },
      });
    } else {
      const shared = {
        tool_id: toolId,
        origin: "direct",
        source_id: PROBLEMS_DEMO_SOURCE,
        session_id: this.id,
        invocation_id: invocationId,
        ...(requested ? { requested_tool_id: requested } : {}),
      };
      this.push({
        type: "invoke_start",
        at: startAt,
        ingestSource: "runtime",
        invocationId,
        toolId,
        query: null,
        tookMs: null,
        error: null,
        inputTokens: null,
        outputTokens: null,
        payload: { v: 2, type: "invoke_start", args_size_bytes: bytes, ts: startAt, ...shared },
      });
      this.push({
        type: outcome,
        at: startAt + ms,
        ingestSource: "runtime",
        invocationId,
        toolId,
        query: null,
        tookMs: ms,
        error: error ?? null,
        inputTokens: null,
        outputTokens: null,
        payload: {
          v: 2,
          type: outcome,
          took_ms: ms,
          ts: startAt + ms,
          ...(error ? { error } : {}),
          ...shared,
        },
      });
    }
    this.clock = startAt + ms;
    // The call's arguments and its result stay in the context of every later round trip.
    this.contextTokens += Math.round(bytes / 4) + 420;
    return this;
  }

  /** The reply that ends the session. */
  finish(): this {
    this.clock += 800;
    this.think(220);
    return this;
  }
}

interface Plan {
  name: string;
  count: number;
  planted?: readonly PlantedProblem[];
  lookAlikeOf?: ProblemKind;
  run: (session: SessionWriter, index: number, rand: Rng) => void;
  /** When set, the sessions start here instead of in a slot of their own across the window. */
  startAt?: (index: number, anchorMs: number) => number;
  /** Every session of the plan sends its model calls (an OpenTelemetry export always has them). */
  alwaysPriced?: boolean;
}

const whole = (rand: Rng, min: number, max: number) => Math.round(min + rand() * (max - min));
const orderId = (rand: Rng) => `ORD-${whole(rand, 10_000, 99_999)}`;

const ORDER_OUTAGE = "503 Service Unavailable: order-service did not answer";
const REFUND_CODE = "validation_failed";
const TICKET_STATUS = (status: string) =>
  `Field "status" is not valid: a closed ticket cannot be set to "${status}". Reopen the ticket first.`;
const ORDER_MISSING = (id: string) => `Order ${id} not found`;
const PRIORITY = 'Field "priority" must be one of low, normal, high';
const QUEUE_CLOSED = "The escalation queue is closed outside support hours";
const CUSTOMER_AMBIGUOUS = "Several customers match. Pass the email address.";

const PLANS: readonly Plan[] = [
  {
    name: "clean-lookup",
    count: 34,
    run: (s, _i, rand) => {
      s.search("find the customer who wrote in")
        .call("find_customer", { ms: whole(rand, 60, 180) })
        .call("get_order", { ms: whole(rand, 80, 240) })
        .call("search_kb", { ms: whole(rand, 220, 380) })
        .call("reply_to_ticket", { ms: whole(rand, 120, 300), bytes: whole(rand, 600, 1_800) })
        .finish();
    },
  },
  {
    name: "clean-refund",
    count: 16,
    run: (s, _i, rand) => {
      s.call("find_customer", { ms: whole(rand, 60, 180) })
        .call("get_order", { ms: whole(rand, 80, 240) })
        .call("issue_refund", { ms: whole(rand, 300, 700), bytes: 210 })
        .call("add_note", { ms: 90, bytes: whole(rand, 200, 500) })
        .finish();
    },
  },

  // Look-alikes: close to an issue, and not one.
  {
    name: "alike-paging",
    count: 6,
    lookAlikeOf: "repeated_call",
    run: (s) => {
      s.call("list_tickets", { bytes: 60 })
        .call("list_tickets", { bytes: 61, gapMs: 900 })
        .call("list_tickets", { bytes: 61, gapMs: 900 })
        .call("reply_to_ticket", { bytes: 900 })
        .finish();
    },
  },
  {
    name: "alike-spaced-notes",
    count: 4,
    lookAlikeOf: "repeated_call",
    run: (s, _i, rand) => {
      for (let n = 0; n < 5; n += 1)
        s.call("add_note", { bytes: whole(rand, 200, 600), gapMs: 3 * MINUTE_MS });
      s.finish();
    },
  },
  {
    name: "alike-two-searches",
    count: 6,
    lookAlikeOf: "search_run",
    run: (s) => {
      s.search("merge duplicate tickets")
        .search("combine two tickets into one")
        .call("update_ticket", { bytes: 140 })
        .finish();
    },
  },
  {
    name: "alike-usual-export",
    count: 26,
    lookAlikeOf: "slow_call",
    run: (s, _i, rand) => {
      s.call("list_tickets", { bytes: 70 })
        .call("export_report", { ms: whole(rand, 14_000, 22_000), bytes: 120 })
        .finish();
    },
  },
  {
    name: "alike-medium-article",
    count: 4,
    lookAlikeOf: "large_arguments",
    run: (s) => {
      s.call("search_kb", { ms: 300 }).call("update_article", { ms: 420, bytes: 60_000 }).finish();
    },
  },
  {
    name: "alike-no-order",
    count: 5,
    lookAlikeOf: "call_circle",
    run: (s) => {
      s.call("get_ticket")
        .call("update_ticket", { bytes: 150 })
        .call("add_note", { bytes: 300 })
        .call("get_ticket")
        .call("update_ticket", { bytes: 150 })
        .finish();
    },
  },
  {
    // The agent names the tool it gets: nothing was guessed.
    name: "alike-asked-by-name",
    count: 4,
    lookAlikeOf: "guessed_tool",
    run: (s) => {
      s.call("find_customer", { requested: "find_customer" })
        .call("get_order")
        .call("reply_to_ticket", { bytes: 700 })
        .finish();
    },
  },
  {
    // The same error all week, one session at a time: a group, never a burst.
    name: "alike-chronic-error",
    count: 24,
    planted: [{ kind: "error_group", subject: "get_order" }],
    lookAlikeOf: "error_burst",
    startAt: (index, anchorMs) => anchorMs - 13 * DAY_MS + index * 13 * HOUR_MS,
    run: (s, _i, rand) => {
      s.call("find_customer")
        .call("get_order", { error: ORDER_MISSING(orderId(rand)), ms: 70 })
        .call("find_customer", { bytes: 110 })
        .call("reply_to_ticket", { bytes: 700 })
        .finish();
    },
  },
  {
    name: "alike-one-fix",
    count: 8,
    planted: [{ kind: "error_group", subject: "update_ticket" }],
    lookAlikeOf: "retry_while_failing",
    run: (s) => {
      s.call("get_ticket")
        .call("update_ticket", { error: PRIORITY, bytes: 150, ms: 40 })
        .call("update_ticket", { bytes: 152 })
        .finish();
    },
  },

  // Planted issues.
  {
    name: "retry-stuck",
    count: 5,
    planted: [
      { kind: "retry_while_failing", subject: "issue_refund" },
      { kind: "error_group", subject: "issue_refund" },
    ],
    run: (s, _i, rand) => {
      s.call("find_customer").call("get_order");
      for (let n = 0; n < 4; n += 1)
        s.call("issue_refund", {
          error: REFUND_CODE,
          ms: whole(rand, 30, 70),
          bytes: 200 + n,
          gapMs: 2_000,
        });
      s.call("escalate_ticket", { bytes: 400 }).finish();
    },
  },
  {
    name: "retry-recovered",
    count: 4,
    planted: [
      { kind: "retry_while_failing", subject: "update_ticket" },
      { kind: "error_group", subject: "update_ticket" },
    ],
    run: (s) => {
      s.call("get_ticket");
      for (const status of ["resolved", "done", "fixed"])
        s.call("update_ticket", { error: TICKET_STATUS(status), ms: 45, bytes: 160, gapMs: 1_800 });
      s.call("update_ticket", { bytes: 190 }).finish();
    },
  },
  {
    name: "outage-first",
    count: 6,
    planted: [
      { kind: "error_burst", subject: "get_order" },
      { kind: "error_group", subject: "get_order" },
    ],
    startAt: (index, anchorMs) => anchorMs - 6 * DAY_MS + index * 40_000,
    run: (s) => {
      s.call("find_customer")
        .call("get_order", { error: ORDER_OUTAGE, ms: 1_920 })
        .call("get_order", { error: ORDER_OUTAGE, ms: 1_910, gapMs: 4_000 })
        .call("add_note", { bytes: 260 })
        .finish();
    },
  },
  {
    name: "outage-second",
    count: 3,
    planted: [
      { kind: "error_burst", subject: "get_order" },
      { kind: "error_group", subject: "get_order" },
    ],
    startAt: (index, anchorMs) => anchorMs - 1 * DAY_MS - 3 * HOUR_MS + index * 50_000,
    run: (s) => {
      s.call("find_customer")
        .call("get_order", { error: ORDER_OUTAGE, ms: 1_915 })
        .call("get_order", { ms: 190, gapMs: 30_000 })
        .call("reply_to_ticket", { bytes: 800 })
        .finish();
    },
  },
  {
    name: "repeat-duplicates",
    count: 5,
    planted: [{ kind: "repeated_call", subject: "get_order" }],
    alwaysPriced: true,
    run: (s, index) => {
      s.call("find_customer", { hash: `customer-${index}` });
      for (let n = 0; n < 6; n += 1)
        s.call("get_order", { hash: `order-${index}`, ms: 180, gapMs: 400 });
      s.call("reply_to_ticket", { hash: `reply-${index}`, ms: 200 }).finish();
    },
  },
  {
    name: "repeat-same-tool",
    count: 6,
    planted: [{ kind: "repeated_call", subject: "add_note" }],
    run: (s, _i, rand) => {
      s.call("list_tickets", { bytes: 64 });
      for (let n = 0; n < 8; n += 1)
        s.call("add_note", { bytes: whole(rand, 240, 900), ms: whole(rand, 70, 130) });
      s.finish();
    },
  },
  {
    name: "circle",
    count: 4,
    planted: [{ kind: "call_circle", subject: "get_ticket>update_ticket" }],
    run: (s) => {
      for (let n = 0; n < 4; n += 1)
        s.call("get_ticket", { bytes: 44 }).call("update_ticket", { bytes: 150 + n });
      s.finish();
    },
  },
  {
    name: "slow-export",
    count: 5,
    planted: [{ kind: "slow_call", subject: "export_report" }],
    run: (s, _i, rand) => {
      s.call("list_tickets", { bytes: 70 })
        .call("export_report", { ms: whole(rand, 45_000, 120_000), bytes: 130 })
        .finish();
    },
  },
  {
    name: "slow-search",
    count: 1,
    planted: [{ kind: "slow_call", subject: "search_kb" }],
    run: (s) => {
      s.call("search_kb", { ms: 9_200 }).call("reply_to_ticket", { bytes: 900 }).finish();
    },
  },
  {
    name: "large-article",
    count: 4,
    planted: [{ kind: "large_arguments", subject: "update_article" }],
    run: (s, _i, rand) => {
      s.call("search_kb", { ms: 290 });
      for (let n = 0; n < 3; n += 1)
        s.call("update_article", {
          ms: whole(rand, 500, 1_900),
          bytes: 250_000 + n * 1_300,
          gapMs: 20_000,
        });
      s.finish();
    },
  },
  {
    name: "search-four",
    count: 5,
    planted: [{ kind: "search_run", subject: "search" }],
    run: (s) => {
      s.search("merge tickets")
        .search("combine duplicate tickets")
        .search("link two tickets together")
        .search("mark ticket as duplicate")
        .call("update_ticket", { bytes: 150 })
        .finish();
    },
  },
  {
    name: "search-five-gave-up",
    count: 2,
    planted: [{ kind: "search_run", subject: "search" }],
    run: (s) => {
      s.search("export the board as a PDF")
        .search("download tickets as PDF")
        .search("print ticket list")
        .search("pdf report")
        .search("save board to file")
        .finish();
    },
  },
  {
    name: "guessed",
    count: 6,
    planted: [{ kind: "guessed_tool", subject: "get_customer>find_customer" }],
    run: (s) => {
      s.call("find_customer", { requested: "get_customer" })
        .call("get_order")
        .call("reply_to_ticket", { bytes: 700 })
        .finish();
    },
  },
  {
    name: "guessed-failed",
    count: 1,
    planted: [
      { kind: "guessed_tool", subject: "get_customer>find_customer" },
      { kind: "error_group", subject: "find_customer" },
    ],
    run: (s) => {
      s.call("find_customer", { requested: "get_customer", error: CUSTOMER_AMBIGUOUS })
        .call("find_customer", { bytes: 130 })
        .call("reply_to_ticket", { bytes: 700 })
        .finish();
    },
  },
  {
    // The refund is turned down and the agent stops there: the session's last call is the failure.
    name: "gave-up",
    count: 6,
    planted: [
      { kind: "ended_on_failure", subject: "escalate_ticket" },
      { kind: "error_group", subject: "escalate_ticket" },
    ],
    // Days before the end of the window: over, not still going.
    startAt: (index, anchorMs) => anchorMs - (3 + index) * DAY_MS - 5 * HOUR_MS,
    run: (s, _i, rand) => {
      s.call("find_customer")
        .call("get_order", { ms: whole(rand, 80, 240) })
        .call("escalate_ticket", { error: QUEUE_CLOSED, ms: 30, bytes: 90 })
        .finish();
    },
  },
  {
    // The escalation fails, and the session goes on to reply: it did not end on the failure.
    name: "alike-went-on",
    count: 4,
    planted: [{ kind: "error_group", subject: "escalate_ticket" }],
    lookAlikeOf: "ended_on_failure",
    run: (s) => {
      s.call("get_order")
        .call("escalate_ticket", { error: QUEUE_CLOSED, ms: 30, bytes: 90 })
        .call("reply_to_ticket", { bytes: 700 })
        .finish();
    },
  },
];

/** Every session of the demo, the last one ending before `anchorMs`. */
export function buildProblemsDemo({ anchorMs }: { anchorMs: number }): ProblemsDemo {
  const rand = mulberry32(SEED);
  const windowStart = anchorMs - (PROBLEMS_DEMO_DAYS - 1) * DAY_MS;

  // Sessions without a set time each get a slot of their own, in a shuffled
  // order, so two of them never run within minutes of each other: only the
  // planted outage puts one error in several sessions at once.
  const free = PLANS.filter((plan) => !plan.startAt).flatMap((plan) =>
    Array.from({ length: plan.count }, (_, index) => `${plan.name}:${index}`),
  );
  for (let i = free.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [free[i], free[j]] = [free[j]!, free[i]!];
  }
  const slotMs = ((PROBLEMS_DEMO_DAYS - 2) * DAY_MS) / free.length;
  const slotStart = new Map(
    free.map((key, slot) => [key, windowStart + Math.floor((slot + rand() * 0.5) * slotMs)]),
  );

  const events: ProblemsDemoEvent[] = [];
  const sessions: ProblemsDemoSession[] = [];
  for (const plan of PLANS) {
    for (let index = 0; index < plan.count; index += 1) {
      const sessionId = `${plan.name}-${String(index + 1).padStart(2, "0")}`;
      const startAt = plan.startAt
        ? plan.startAt(index, anchorMs)
        : slotStart.get(`${plan.name}:${index}`)!;
      const priced = rand() < PRICED_SHARE || plan.alwaysPriced === true;
      const writer = new SessionWriter(sessionId, startAt, priced);
      plan.run(writer, index, rand);
      events.push(...writer.events);
      sessions.push({
        sessionId,
        plan: plan.name,
        planted: plan.planted ?? [],
        lookAlikeOf: plan.lookAlikeOf ?? null,
        priced,
      });
    }
  }
  return { events: events.sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1)), sessions };
}

/** The demo's events as the detectors read them: what the page's query returns for the stored rows. */
export function problemsDemoRows(events: readonly ProblemsDemoEvent[]): ProblemEventRow[] {
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  return events.map((event) => ({
    id: event.key,
    type: event.type,
    sessionId: event.sessionId,
    at: event.at,
    invocationId: event.invocationId,
    toolId: event.toolId,
    tookMs: event.tookMs,
    error: event.error ?? text(event.payload.error),
    argsBytes:
      typeof event.payload.args_size_bytes === "number" ? event.payload.args_size_bytes : null,
    argHash: text(event.payload.arg_hash),
    requestedToolId: text(event.payload.requested_tool_id),
    model: text(event.payload.model),
    inputTokens: event.inputTokens,
    outputTokens: event.outputTokens,
    costUsd: null,
  }));
}

/** A trace event id for the demo: stable for one project and event key, in UUID layout (version 8). */
export function problemsDemoEventId(projectId: string, key: string): string {
  const hex = createHash("sha256")
    .update(`problems-demo:${projectId}:${key}`, "utf8")
    .digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
