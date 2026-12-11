import { createHash } from "node:crypto";

/**
 * A fictional library desk whose agent filters the books it finds before it answers, as OTLP JSON
 * bodies the traces route takes: for local screenshots and checks of the Decision step. One desk
 * sends its decisions under `ratel.decision.*`, on spans of their own. The other sends them under
 * names of its own on the run's root, so a project needs a decision mapping (ADR-0026) to see them.
 *
 * Deterministic for an anchor. All of it is invented: no real data.
 */

type Value = string | number | boolean;
type Attributes = Record<string, Value>;

interface SeedItem {
  id: string;
  verdict: "keep" | "remove" | "unsure";
  probability: number;
}

interface SeedDecision {
  attributes: Attributes;
  /** From the turn's start. */
  startMs: number;
  durationMs: number;
  /** Under the tool call, or beside it. */
  inTool: boolean;
  items?: readonly SeedItem[];
  failed?: boolean;
}

export interface SeedTurn {
  ask: string;
  reply: string;
  decision?: SeedDecision;
  /** On the `invoke_agent` root. */
  rootAttributes?: Attributes;
  /** Calls of `search_books`; one by default. */
  searches?: number;
}

export interface SeedSession {
  id: string;
  turns: readonly SeedTurn[];
}

const FILTER = {
  "ratel.decision.name": "book_relevance",
  "ratel.decision.threshold": 0.1,
  "gen_ai.provider.name": "acme",
  "gen_ai.request.model": "sieve-1",
};
const IN_TOOL = { startMs: 4_400, inTool: true } as const;

/** Each way a decision can end, and a session that has none. */
export const DECISION_SESSIONS: readonly SeedSession[] = [
  {
    id: "desk-sailing-ships",
    turns: [
      {
        ask: "Do you have a book about old sailing ships?",
        reply:
          "Yes. Two are on the shelf today: one with drawings of the ships, one about life on board.",
        decision: {
          ...IN_TOOL,
          durationMs: 820,
          attributes: {
            ...FILTER,
            "ratel.decision.outcome": "applied",
            "ratel.decision.input_count": 10,
            "ratel.decision.kept_count": 6,
            "ratel.decision.removed_count": 4,
            "ratel.decision.unsure_count": 2,
          },
          items: [
            { id: "book-4107", verdict: "keep", probability: 0.98 },
            { id: "book-4112", verdict: "keep", probability: 0.96 },
            { id: "book-4098", verdict: "remove", probability: 0.03 },
            { id: "book-4120", verdict: "keep", probability: 0.93 },
            { id: "book-4075", verdict: "unsure", probability: 0.44 },
            { id: "book-4131", verdict: "remove", probability: 0.06 },
            { id: "book-4101", verdict: "keep", probability: 0.91 },
            { id: "book-4066", verdict: "remove", probability: 0.02 },
            { id: "book-4140", verdict: "unsure", probability: 0.38 },
            { id: "book-4083", verdict: "remove", probability: 0.05 },
          ],
        },
      },
      {
        ask: "And one for children?",
        reply: "Yes. There is a picture book on the second floor, for ages 6 and up.",
        decision: {
          startMs: 5_260,
          inTool: false,
          durationMs: 540,
          attributes: {
            ...FILTER,
            "ratel.decision.outcome": "applied",
            "ratel.decision.input_count": 12,
            "ratel.decision.removed_count": 2,
          },
        },
      },
    ],
  },
  {
    id: "desk-chess-openings",
    turns: [
      {
        ask: "Which book explains chess openings?",
        reply: "Start with the short guide in the games section. It has one opening per page.",
        decision: {
          ...IN_TOOL,
          startMs: 3_150,
          durationMs: 2_000,
          attributes: {
            ...FILTER,
            "ratel.decision.outcome": "timeout",
            "ratel.decision.input_count": 6,
            "ratel.decision.kept_count": 6,
            "ratel.decision.removed_count": 0,
          },
          failed: true,
        },
      },
    ],
  },
  {
    id: "desk-new-atlas",
    turns: [
      {
        ask: "Is the new atlas back yet?",
        reply: "Yes. A reader returned it this morning.",
        decision: {
          ...IN_TOOL,
          durationMs: 4,
          attributes: {
            ...FILTER,
            "ratel.decision.outcome": "skipped",
            "ratel.decision.input_count": 1,
          },
        },
      },
    ],
  },
  {
    id: "desk-opening-hours",
    turns: [
      {
        ask: "When do you open on Saturday?",
        reply: "We open at ten on Saturday.",
      },
    ],
  },
];

/** Under the desk's own names, on the root. `sure` leaves the `maybe` books out. */
const sifted = (values: Record<string, number>): Attributes =>
  Object.fromEntries(
    Object.entries({ runs: 1, passed: 0, late: 0, broke: 0, ...values }).map(([key, value]) => [
      `branch.sift.${key}`,
      value,
    ]),
  );

/** The same desk with no `ratel.decision.*` at all. */
export const OWN_NAME_SESSIONS: readonly SeedSession[] = [
  {
    id: "branch-sailing-ships",
    turns: [
      {
        ask: "Do you have a book about old sailing ships?",
        reply:
          "Yes. Two are on the shelf today: one with drawings of the ships, one about life on board.",
        rootAttributes: sifted({ seen: 10, sure: 4, maybe: 2, out: 4, ms: 850 }),
      },
      {
        ask: "And one for children?",
        reply: "Yes. There is a picture book on the second floor, for ages 6 and up.",
        rootAttributes: sifted({ seen: 11, sure: 9, maybe: 0, out: 2, ms: 720 }),
        searches: 2,
      },
    ],
  },
  {
    id: "branch-new-atlas",
    turns: [
      {
        ask: "Is the new atlas back yet?",
        reply: "Yes. A reader returned it this morning.",
        rootAttributes: sifted({ runs: 0, passed: 1 }),
      },
    ],
  },
  {
    id: "branch-chess-openings",
    turns: [
      {
        ask: "Which book explains chess openings?",
        reply: "Start with the short guide in the games section. It has one opening per page.",
        rootAttributes: sifted({ seen: 6, out: 0, late: 1, ms: 2_000 }),
      },
    ],
  },
];

const SESSION_GAP_MS = 10 * 60_000;
const TURN_GAP_MS = 95_000;
const PLANNER = "claude-haiku-5-5";
const WRITER = "claude-sonnet-5-5";

/** One body per session, the last one a few minutes before the anchor. */
export function renderDecisionSessions(
  sessions: readonly SeedSession[],
  anchorMs: number,
): object[] {
  return sessions.map((session, i) => {
    const start = anchorMs - (sessions.length - i) * SESSION_GAP_MS;
    const spans = session.turns.flatMap((turn, n) =>
      turnSpans(session, turn, n, start + n * TURN_GAP_MS),
    );
    return {
      resourceSpans: [
        {
          resource: { attributes: keyValues({ "service.name": "library-desk" }) },
          scopeSpans: [{ scope: { name: "library-desk" }, spans }],
        },
      ],
    };
  });
}

function turnSpans(session: SeedSession, turn: SeedTurn, n: number, t0: number): object[] {
  const traceId = hexOf(`${session.id}:${n}:${t0}`, 32);
  const idOf = (name: string) => hexOf(`${traceId}:${name}`, 16);
  const history = session.turns
    .slice(0, n)
    .flatMap((past) => [message("user", past.ask), message("assistant", past.reply)]);
  const asked = [...history, message("user", turn.ask)];
  const span = (
    name: string,
    key: string,
    fromMs: number,
    toMs: number,
    attributes: Attributes,
    over: object = {},
  ) => ({
    traceId,
    spanId: idOf(key),
    parentSpanId: idOf("root"),
    name,
    kind: 1,
    startTimeUnixNano: nanos(t0 + fromMs),
    endTimeUnixNano: nanos(t0 + toMs),
    attributes: keyValues({ "gen_ai.conversation.id": session.id, ...attributes }),
    status: {},
    ...over,
  });
  const chat = (
    key: string,
    model: string,
    fromMs: number,
    toMs: number,
    tokens: readonly [number, number],
    output: object,
  ) =>
    span(
      `chat ${model}`,
      key,
      fromMs,
      toMs,
      {
        "gen_ai.operation.name": "chat",
        "gen_ai.provider.name": "anthropic",
        "gen_ai.request.model": model,
        "gen_ai.usage.input_tokens": tokens[0],
        "gen_ai.usage.output_tokens": tokens[1],
        "gen_ai.input.messages": JSON.stringify(asked),
        "gen_ai.output.messages": JSON.stringify([output]),
      },
      { kind: 3 },
    );
  const searches = turn.searches ?? 1;
  const toolMs = 2_800 / searches;
  const { decision } = turn;
  return [
    span(
      "invoke_agent library-desk",
      "root",
      0,
      11_900,
      {
        "gen_ai.operation.name": "invoke_agent",
        "gen_ai.agent.name": "library-desk",
        "gen_ai.input.messages": JSON.stringify([message("user", turn.ask)]),
        ...turn.rootAttributes,
      },
      { parentSpanId: undefined },
    ),
    chat("plan", PLANNER, 200, 2_300, [3_900, 96], toolCall(turn.ask)),
    ...Array.from({ length: searches }, (_, i) =>
      span(
        "execute_tool search_books",
        `tool-${i}`,
        2_400 + i * toolMs,
        2_400 + (i + 1) * toolMs - 10,
        {
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": "search_books",
          "gen_ai.tool.call.arguments": JSON.stringify({ query: turn.ask }),
        },
      ),
    ),
    ...(decision
      ? [
          span(
            `decide ${decision.attributes["ratel.decision.name"]}`,
            "decision",
            decision.startMs,
            decision.startMs + decision.durationMs,
            decision.attributes,
            {
              parentSpanId: idOf(decision.inTool ? "tool-0" : "root"),
              status: decision.failed ? { code: 2 } : {},
              events: (decision.items ?? []).map((item) => ({
                name: "ratel.decision.item",
                timeUnixNano: nanos(t0 + decision.startMs + decision.durationMs),
                attributes: keyValues({
                  "ratel.decision.item.id": item.id,
                  "ratel.decision.item.verdict": item.verdict,
                  "ratel.decision.item.probability": item.probability,
                }),
              })),
            },
          ),
        ]
      : []),
    chat("check", PLANNER, 5_900, 7_300, [4_700, 41], message("assistant", "I have enough.")),
    chat("write", WRITER, 7_400, 11_800, [2_600, 210], message("assistant", turn.reply)),
  ];
}

function message(role: string, content: string) {
  return { role, parts: [{ type: "text", content }] };
}

function toolCall(query: string) {
  return {
    role: "assistant",
    parts: [{ type: "tool_call", id: "call-1", name: "search_books", arguments: { query } }],
  };
}

function keyValues(attributes: Attributes) {
  return Object.entries(attributes).map(([key, value]) => ({
    key,
    value:
      typeof value === "string"
        ? { stringValue: value }
        : typeof value === "boolean"
          ? { boolValue: value }
          : Number.isInteger(value)
            ? { intValue: String(value) }
            : { doubleValue: value },
  }));
}

function nanos(ms: number): string {
  return `${Math.round(ms)}000000`;
}

function hexOf(text: string, length: number): string {
  return createHash("sha256").update(text).digest("hex").slice(0, length);
}
