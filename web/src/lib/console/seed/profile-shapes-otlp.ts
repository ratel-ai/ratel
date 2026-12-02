import { createHash } from "node:crypto";

/**
 * Two projects that are not the chat the console was built for (RTL-410), as
 * OTLP JSON bodies the traces route takes, for local screenshots and checks:
 *
 * - **agent host** (Beluga MCP's shape): an `invoke_agent claude|codex` root per
 *   run and the calls that agent made to the host's own tools, no model spans,
 *   no words. Three releases, one much worse; Codex misreads `plan_gate`;
 *   `plan_start_task` fails on many calls; `task_get` sometimes hangs;
 *   `wait_for_chat` is a long-poll; the oldest release sends no `ratel.run.*`.
 * - **content off** (Cato's shape): a chat whose model calls carry user and
 *   assistant message slots with empty text.
 *
 * Deterministic for a seed and an anchor. Counts and names only: no real data.
 */

type AttrValue = string | number | boolean;
type Attrs = Array<readonly [string, AttrValue]>;

interface Span {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: number;
  start: number;
  end: number;
  attrs: Attrs;
  error?: string;
}

const KIND_INTERNAL = 1;
const KIND_SERVER = 2;
const KIND_CLIENT = 3;
const STATUS_ERROR = 2;
const DAY_MS = 86_400_000;
const MAX_BODY_SPANS = 400;

const hexOf = (text: string, length: number): string =>
  createHash("sha256").update(text).digest("hex").slice(0, length);

/** mulberry32: small, seeded, good enough for a fixture. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function anyValue(value: AttrValue): Record<string, unknown> {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
}

function encode(span: Span): Record<string, unknown> {
  return {
    traceId: span.traceId,
    spanId: span.spanId,
    ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
    name: span.name,
    kind: span.kind,
    startTimeUnixNano: `${Math.round(span.start)}000000`,
    endTimeUnixNano: `${Math.round(Math.max(span.start, span.end))}000000`,
    attributes: span.attrs.map(([key, value]) => ({ key, value: anyValue(value) })),
    status: span.error ? { code: STATUS_ERROR, message: span.error } : {},
  };
}

interface Run {
  resource: Attrs;
  spans: Span[];
}

/** Bodies of at most {@link MAX_BODY_SPANS} spans, one resource per body. */
function bodies(runs: readonly Run[], scope: string): object[] {
  const groups = new Map<string, { resource: Attrs; spans: Span[] }>();
  for (const run of runs) {
    const key = JSON.stringify(run.resource);
    const group = groups.get(key) ?? { resource: run.resource, spans: [] };
    group.spans.push(...run.spans);
    groups.set(key, group);
  }
  const out: object[] = [];
  for (const { resource, spans } of groups.values()) {
    for (let i = 0; i < spans.length; i += MAX_BODY_SPANS) {
      out.push({
        resourceSpans: [
          {
            resource: {
              attributes: resource.map(([key, value]) => ({ key, value: anyValue(value) })),
            },
            scopeSpans: [
              { scope: { name: scope }, spans: spans.slice(i, i + MAX_BODY_SPANS).map(encode) },
            ],
          },
        ],
      });
    }
  }
  return out;
}

export interface ShapeOptions {
  anchorMs: number;
  days?: number;
  seed?: number;
}

export interface ShapeResult {
  bodies: object[];
  runs: number;
  spans: number;
}

/* --- agent host -------------------------------------------------------------------------- */

const RELEASES = [
  { version: "3.7.0", weight: 0.3, rootFail: 0.35, runAttrs: false },
  { version: "3.7.1", weight: 0.3, rootFail: 0, runAttrs: true },
  { version: "3.8.0", weight: 0.4, rootFail: 0.05, runAttrs: true },
] as const;

interface ToolPlan {
  name: string;
  medianMs: number;
  /** Failure share by caller. */
  fail: { claude: number; codex: number };
  error: string;
}

const HOST_TOOLS: readonly ToolPlan[] = [
  { name: "task_get", medianMs: 26, fail: { claude: 0.01, codex: 0.01 }, error: "tool_error" },
  { name: "plan_update", medianMs: 80, fail: { claude: 0.04, codex: 0.1 }, error: "validation" },
  { name: "plan_gate", medianMs: 60, fail: { claude: 0.013, codex: 0.15 }, error: "validation" },
  { name: "send_to_chat", medianMs: 120, fail: { claude: 0.02, codex: 0.2 }, error: "denied" },
  {
    name: "plan_start_task",
    medianMs: 150,
    fail: { claude: 0.42, codex: 0.42 },
    error: "not_startable",
  },
  {
    name: "task_brief_edit",
    medianMs: 90,
    fail: { claude: 0.02, codex: 0.03 },
    error: "tool_error",
  },
];

function pick<T>(random: () => number, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)]!;
}

function release(random: () => number): (typeof RELEASES)[number] {
  let roll = random();
  for (const r of RELEASES) {
    roll -= r.weight;
    if (roll <= 0) return r;
  }
  return RELEASES[RELEASES.length - 1]!;
}

/** An agent host's runs: about `conversations` × 5 runs over the window. */
export function renderAgentHostOtlp(opts: ShapeOptions & { conversations?: number }): ShapeResult {
  const random = rng(opts.seed ?? 410);
  const days = opts.days ?? 14;
  const start = opts.anchorMs - days * DAY_MS;
  const runs: Run[] = [];
  const conversations = opts.conversations ?? 120;
  for (let c = 0; c < conversations; c += 1) {
    const conversationId = `chat-${hexOf(`host:conv:${c}`, 10)}`;
    const user = `user-${(c % 9) + 1}`;
    const caller = random() < 0.4 ? "codex" : "claude";
    const rel = release(random);
    let at = start + random() * (days - 1) * DAY_MS;
    const runCount = 2 + Math.floor(random() * 6);
    for (let r = 0; r < runCount; r += 1) {
      const traceId = hexOf(`host:trace:${c}:${r}`, 32);
      const rootId = hexOf(`host:root:${c}:${r}`, 16);
      const spans: Span[] = [];
      let t = at + 12_000 + random() * 12_000;
      const calls = 1 + Math.floor(random() * 6);
      let lastFailed = false;
      for (let k = 0; k < calls; k += 1) {
        const tool = k === 0 ? HOST_TOOLS[0]! : pick(random, HOST_TOOLS);
        const stalled = tool.name === "task_get" && random() < 0.03;
        const took = stalled ? 60_000 : tool.medianMs * (0.5 + random());
        const failed = random() < tool.fail[caller];
        lastFailed = failed;
        const named = rel.runAttrs || random() < 0.4;
        spans.push({
          traceId,
          spanId: hexOf(`host:span:${c}:${r}:${k}`, 16),
          parentSpanId: rootId,
          name: `execute_tool ${tool.name}`,
          kind: KIND_SERVER,
          start: t,
          end: t + took,
          attrs: [
            ["gen_ai.operation.name", "execute_tool"],
            ["gen_ai.tool.name", tool.name],
            ["gen_ai.conversation.id", conversationId],
            ...(named ? ([["gen_ai.agent.name", caller]] as Attrs) : []),
            ...(failed ? ([["error.type", tool.error]] as Attrs) : []),
          ],
          ...(failed ? { error: tool.error } : {}),
        });
        t += took + 2_000 + random() * 25_000;
        // Now and then the agent waits for the person on the long-poll.
        if (random() < 0.15) {
          const wait = 30_000 + random() * 90_000;
          spans.push({
            traceId,
            spanId: hexOf(`host:wait:${c}:${r}:${k}`, 16),
            parentSpanId: rootId,
            name: "execute_tool wait_for_chat",
            kind: KIND_SERVER,
            start: t,
            end: t + wait,
            attrs: [
              ["gen_ai.operation.name", "execute_tool"],
              ["gen_ai.tool.name", "wait_for_chat"],
              ["gen_ai.conversation.id", conversationId],
            ],
          });
          t += wait;
        }
      }
      // Most agents recover from a failed call: one more call that works ends the run.
      if (lastFailed && random() < 0.85) {
        spans.push({
          traceId,
          spanId: hexOf(`host:recover:${c}:${r}`, 16),
          parentSpanId: rootId,
          name: "execute_tool task_get",
          kind: KIND_SERVER,
          start: t,
          end: t + 30,
          attrs: [
            ["gen_ai.operation.name", "execute_tool"],
            ["gen_ai.tool.name", "task_get"],
            ["gen_ai.conversation.id", conversationId],
            ...(rel.runAttrs ? ([["gen_ai.agent.name", caller]] as Attrs) : []),
          ],
        });
        t += 2_000;
        lastFailed = false;
      }
      const end = t + 5_000 + random() * 60_000;
      const runFailed = lastFailed || random() < rel.rootFail;
      spans.unshift({
        traceId,
        spanId: rootId,
        parentSpanId: null,
        name: `invoke_agent ${caller}`,
        kind: KIND_INTERNAL,
        start: at,
        end,
        attrs: [
          ["gen_ai.operation.name", "invoke_agent"],
          ["gen_ai.conversation.id", conversationId],
          ...(rel.runAttrs
            ? ([
                ["gen_ai.agent.name", caller],
                ["ratel.run.outcome", runFailed ? "error" : "ok"],
                ["ratel.run.tool_calls", calls],
                ["ratel.harness.name", caller === "codex" ? "codex" : "claude-code"],
              ] as Attrs)
            : []),
        ],
        ...(runFailed ? { error: "run_failed" } : {}),
      });
      runs.push({
        resource: [
          ["service.name", "beluga-mcp"],
          ["service.version", rel.version],
          ["user.id", user],
        ],
        spans,
      });
      // A failed run often ends the conversation: the person gave up.
      if (runFailed && random() < 0.7) break;
      at = end + 60_000 + random() * 40 * 60_000;
    }
  }
  return {
    bodies: bodies(runs, "beluga-mcp"),
    runs: runs.length,
    spans: runs.reduce((n, run) => n + run.spans.length, 0),
  };
}

/* --- content off ------------------------------------------------------------------------- */

const CHAT_TOOLS = ["lookup_order", "refund_order", "update_address", "search_help"] as const;
const EMPTY_MESSAGES = JSON.stringify([{ role: "user", parts: [{ type: "text", content: "" }] }]);
const EMPTY_REPLY = JSON.stringify([
  { role: "assistant", parts: [{ type: "text", content: "" }], finish_reason: "stop" },
]);

/** A support chat with content capture off: message slots arrive with empty text. */
export function renderContentOffOtlp(opts: ShapeOptions & { conversations?: number }): ShapeResult {
  const random = rng(opts.seed ?? 411);
  const days = opts.days ?? 14;
  const start = opts.anchorMs - days * DAY_MS;
  const runs: Run[] = [];
  const conversations = opts.conversations ?? 260;
  for (let c = 0; c < conversations; c += 1) {
    const conversationId = `support-${hexOf(`chat:conv:${c}`, 10)}`;
    const user = `customer-${(c % 23) + 1}`;
    let at = start + random() * (days - 1) * DAY_MS;
    const turns = 1 + Math.floor(random() * 4);
    for (let r = 0; r < turns; r += 1) {
      const traceId = hexOf(`chat:trace:${c}:${r}`, 32);
      const rootId = hexOf(`chat:root:${c}:${r}`, 16);
      const who: Attrs = [
        ["gen_ai.conversation.id", conversationId],
        ["user.id", user],
      ];
      const spans: Span[] = [];
      let t = at + 200;
      const calls = Math.floor(random() * 3);
      for (let k = 0; k <= calls; k += 1) {
        const took = 800 + random() * 2_000;
        spans.push({
          traceId,
          spanId: hexOf(`chat:model:${c}:${r}:${k}`, 16),
          parentSpanId: rootId,
          name: "chat claude-sonnet-4-5",
          kind: KIND_CLIENT,
          start: t,
          end: t + took,
          attrs: [
            ["gen_ai.operation.name", "chat"],
            ["gen_ai.provider.name", "anthropic"],
            ["gen_ai.request.model", "claude-sonnet-4-5"],
            ["gen_ai.usage.input_tokens", 1_200 + Math.floor(random() * 800)],
            ["gen_ai.usage.output_tokens", 80 + Math.floor(random() * 200)],
            ...who,
            ["gen_ai.input.messages", EMPTY_MESSAGES],
            ["gen_ai.output.messages", EMPTY_REPLY],
          ],
        });
        t += took;
        if (k < calls) {
          const tool = pick(random, CHAT_TOOLS);
          const failed = tool === "refund_order" && random() < 0.25;
          const toolMs = 150 + random() * 900;
          spans.push({
            traceId,
            spanId: hexOf(`chat:tool:${c}:${r}:${k}`, 16),
            parentSpanId: rootId,
            name: `execute_tool ${tool}`,
            kind: KIND_INTERNAL,
            start: t,
            end: t + toolMs,
            attrs: [
              ["gen_ai.operation.name", "execute_tool"],
              ["gen_ai.tool.name", tool],
              ...who,
              ...(failed ? ([["error.type", "payment_declined"]] as Attrs) : []),
            ],
            ...(failed ? { error: "payment_declined" } : {}),
          });
          t += toolMs;
        }
      }
      spans.unshift({
        traceId,
        spanId: rootId,
        parentSpanId: null,
        name: "invoke_agent support",
        kind: KIND_INTERNAL,
        start: at,
        end: t + 100,
        attrs: [
          ["gen_ai.operation.name", "invoke_agent"],
          ["gen_ai.agent.name", "support"],
          ...who,
        ],
      });
      runs.push({
        resource: [
          ["service.name", "support-chat"],
          ["service.version", "1.4.2"],
        ],
        spans,
      });
      at = t + 30_000 + random() * 10 * 60_000;
    }
  }
  return {
    bodies: bodies(runs, "support-chat"),
    runs: runs.length,
    spans: runs.reduce((n, run) => n + run.spans.length, 0),
  };
}
