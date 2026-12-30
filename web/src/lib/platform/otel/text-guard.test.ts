import assert from "node:assert/strict";
import { test } from "node:test";
import { context, createTraceState, ROOT_CONTEXT, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { ExportResultCode } from "@opentelemetry/core";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
  type SpanExporter,
} from "@opentelemetry/sdk-trace-base";
import { MODEL_CALL_TRACER, setSpanSubject, withAgentText } from "@/lib/contracts/self-telemetry";
import { traceMcpToolCall } from "@/lib/mcp/telemetry/trace-tool-call";
import { withAgentRun } from "@/lib/platform/agent-run";
import { runWithLogContext } from "@/lib/platform/logger";
import {
  type ModelCallMeta,
  setModelCallSink,
  setModelCallTracer,
  trackModelCall,
} from "@/lib/platform/model-call";
import { guardedBatchProcessor } from "@/lib/platform/otel/ratel-export";
import { type TextGuardDeps, TextGuardExporter } from "@/lib/platform/otel/text-guard";

const MARKER = "MARKER-customer-text";
const NO_TEXT = "org-no-text";
const TEXT = "org-text";
const PROJECTS = new Map([
  ["project-no-text", NO_TEXT],
  ["project-text", TEXT],
]);

/** An edition's rule: only `org-text` may export its text. */
const editionRule: TextGuardDeps = {
  loadRule: async () => async (ids) => new Set(ids.filter((id) => id === TEXT)),
  organizationsOfProjects: async (ids) =>
    new Map(ids.flatMap((id) => (PROJECTS.has(id) ? [[id, PROJECTS.get(id)!] as const] : []))),
  warn: () => {},
};

/** What leaves through the guard, for the spans `emit` makes. */
async function exported(
  deps: TextGuardDeps,
  emit: (provider: BasicTracerProvider) => Promise<void> | void,
): Promise<ReadableSpan[]> {
  const out = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(new TextGuardExporter(out, deps))],
  });
  const restores = [
    setModelCallTracer(provider.getTracer(MODEL_CALL_TRACER)),
    setModelCallSink({ info: () => {}, warn: () => {} }),
  ];
  try {
    await emit(provider);
    await provider.forceFlush();
    return [...out.getFinishedSpans()];
  } finally {
    for (const restore of restores) restore();
    await provider.shutdown();
  }
}

const payload = (spans: ReadableSpan[]) =>
  JSON.stringify(
    spans.map(({ name, attributes, events, links, status }) => ({
      name,
      attributes,
      events,
      links,
      status,
    })),
  );

const META: ModelCallMeta = {
  provider: "anthropic",
  model: "claude-haiku-4-5",
  feature: "alert_draft",
  payer: "ratel",
};

/** One model call with the marker in every content field the seam can carry. */
const modelCall = (meta: Partial<ModelCallMeta> = {}) =>
  trackModelCall(
    {
      ...META,
      ...meta,
      content: {
        system: [{ type: "text", content: `${MARKER} system` }],
        input: [
          {
            role: "user",
            parts: [
              { type: "text", content: `${MARKER} prompt` },
              { type: "tool_call_response", id: "1", response: `${MARKER} result` },
            ],
          },
        ],
        output: () => [
          {
            role: "assistant",
            parts: [
              { type: "reasoning", content: `${MARKER} reasoning` },
              { type: "tool_call", id: "1", name: "t", arguments: { q: `${MARKER} args` } },
            ],
          },
        ],
      },
    },
    async () => "answer",
    () => ({ inputTokens: 7, outputTokens: 3 }),
  );

type Ids = { organizationId?: string; projectId?: string };

/** The three ways text reaches the self-telemetry projects. */
const PATHS: Record<string, (ids: Ids, provider: BasicTracerProvider) => Promise<unknown>> = {
  "model call": (ids) => modelCall(ids),
  "agent run": (ids) =>
    runWithLogContext(
      {
        ...(ids.projectId ? { project_id: ids.projectId } : {}),
        ...(ids.organizationId ? { org_id: ids.organizationId } : {}),
      },
      () =>
        withAgentRun({ name: "job", conversationId: "job-1", ask: `${MARKER} ask` }, () =>
          modelCall(),
        ),
    ),
  "MCP tool call": (ids, provider) =>
    traceMcpToolCall(
      {
        toolName: "run_rql",
        args: { query: `${MARKER} args` },
        auth: { kind: "project-agent", projectId: "p" } as never,
        // A tool call always names a project.
        projectId: ids.projectId ?? (ids.organizationId ? "project-text" : "project-unknown"),
        organizationId: ids.organizationId ?? null,
      },
      async () => ({ data: `${MARKER} result` }),
      {
        requestHeaders: async () => null,
        tracer: () => provider.getTracer("ratel-cloud/mcp"),
        now: () => 0,
      },
    ),
};

const failing = async (): Promise<never> => {
  throw new Error("db down");
};

const CASES: { name: string; ids: Ids; deps?: Partial<TextGuardDeps>; text: boolean }[] = [
  { name: "an organization that may", ids: { organizationId: TEXT }, text: true },
  { name: "a project of one that may", ids: { projectId: "project-text" }, text: true },
  { name: "an organization that may not", ids: { organizationId: NO_TEXT }, text: false },
  { name: "a project of one that may not", ids: { projectId: "project-no-text" }, text: false },
  {
    name: "a project of one that may not, called by one that may",
    ids: { organizationId: TEXT, projectId: "project-no-text" },
    text: false,
  },
  { name: "an unknown organization", ids: { organizationId: "org-unknown" }, text: false },
  { name: "an unknown project", ids: { projectId: "project-unknown" }, text: false },
  { name: "no organization and no project", ids: {}, text: false },
  {
    name: "a rule that fails",
    ids: { organizationId: TEXT },
    deps: { loadRule: async () => failing },
    text: false,
  },
  {
    name: "an edition that cannot be loaded",
    ids: { organizationId: TEXT },
    deps: { loadRule: failing },
    text: false,
  },
  {
    name: "an edition that does not load in time",
    ids: { organizationId: TEXT },
    deps: { loadRule: () => new Promise(() => {}), deadlineMs: 5 },
    text: false,
  },
  {
    name: "a project read that fails",
    ids: { projectId: "project-text" },
    deps: { organizationsOfProjects: failing },
    text: false,
  },
  {
    name: "a rule that does not answer",
    ids: { organizationId: TEXT },
    deps: { loadRule: async () => () => new Promise(() => {}), deadlineMs: 5 },
    text: false,
  },
  {
    name: "no rule (the open-source edition)",
    ids: {},
    deps: { loadRule: async () => undefined },
    text: true,
  },
];

for (const [path, emit] of Object.entries(PATHS)) {
  test(`${path}: the text leaves only for an organization the edition names`, async () => {
    for (const c of CASES) {
      const spans = await exported({ ...editionRule, ...c.deps }, async (provider) => {
        await emit(c.ids, provider);
      });
      assert.equal(spans.length, path === "agent run" ? 2 : 1, c.name);
      assert.equal(payload(spans).includes(MARKER), c.text, c.name);
    }
  });
}

test("a span without its text keeps its name, ids, model, tokens, timing and outcome", async () => {
  const [span] = await exported(editionRule, async () => {
    await modelCall({ organizationId: NO_TEXT });
  });
  assert.equal(span!.name, "chat claude-haiku-4-5");
  assert.deepEqual(span!.attributes, {
    "gen_ai.operation.name": "chat",
    "gen_ai.provider.name": "anthropic",
    "gen_ai.request.model": "claude-haiku-4-5",
    "gen_ai.agent.name": "alert_draft",
    "gen_ai.usage.input_tokens": 7,
    "gen_ai.usage.output_tokens": 3,
  });
  assert.ok(span!.endTime[0] > 0);
});

test("an attribute nobody listed, a list, a link, an event and a status message are text", async () => {
  const [span] = await exported(editionRule, (provider) => {
    const made = provider.getTracer(MODEL_CALL_TRACER).startSpan("chat m", {
      attributes: {
        "some.new.attribute": MARKER,
        "gen_ai.tool.name": [MARKER],
        "error.type": "RateLimitError",
        count: 2,
      },
      links: [
        {
          context: { traceId: "1".repeat(32), spanId: "2".repeat(16), traceFlags: 1 },
          attributes: { note: MARKER },
        },
      ],
    });
    setSpanSubject(made, { organizationId: NO_TEXT });
    made.recordException(new Error(MARKER));
    made.setStatus({ code: SpanStatusCode.ERROR, message: MARKER });
    made.end();
  });
  assert.ok(!payload([span!]).includes(MARKER));
  assert.deepEqual(span!.attributes, { "error.type": "RateLimitError", count: 2 });
  assert.deepEqual(span!.status, { code: SpanStatusCode.ERROR });
  assert.deepEqual([span!.links, span!.events], [[], []]);
});

test("a metadata value that is not one short word is text", async () => {
  const [span] = await exported(editionRule, (provider) => {
    const made = provider.getTracer(MODEL_CALL_TRACER).startSpan("execute_tool t", {
      attributes: {
        "gen_ai.conversation.id": `${MARKER} in an id`,
        "gen_ai.agent.name": MARKER.repeat(50),
        "gen_ai.tool.name": "run_rql",
      },
    });
    setSpanSubject(made, { organizationId: NO_TEXT });
    made.end();
  });
  assert.deepEqual(span!.attributes, { "gen_ai.tool.name": "run_rql" });
});

test("an agent's words need no owner to be left out, and stay where there is no rule", async () => {
  for (const [path, emit] of Object.entries(PATHS)) {
    const agentWork = async (provider: BasicTracerProvider) => {
      await withAgentText(() => emit({ organizationId: TEXT }, provider));
    };
    assert.ok(!payload(await exported(editionRule, agentWork)).includes(MARKER), path);
    const open = { ...editionRule, loadRule: async () => undefined };
    assert.ok(payload(await exported(open, agentWork)).includes(MARKER), path);
  }
});

test("what a client says of itself leaves as a hash of its session and a known name", async () => {
  const provided = (session: string, agent: string) =>
    exported(editionRule, (provider) => {
      const made = provider.getTracer(MODEL_CALL_TRACER).startSpan("execute_tool t", {
        attributes: {
          "mcp.method.name": "tools/call",
          "mcp.session.id": session,
          "gen_ai.agent.name": agent,
        },
      });
      setSpanSubject(made, { organizationId: NO_TEXT });
      made.end();
    }).then(([span]) => span!.attributes);
  const first = await provided(MARKER, "claude-code");
  assert.match(String(first["mcp.session.id"]), /^sha256-[0-9a-f]{32}$/);
  assert.equal(first["gen_ai.agent.name"], "claude-code");
  const second = await provided(MARKER, MARKER);
  assert.equal(second["mcp.session.id"], first["mcp.session.id"], "one session still groups");
  assert.equal(second["gen_ai.agent.name"], "other");
  assert.notEqual((await provided("another", "x"))["mcp.session.id"], first["mcp.session.id"]);
});

test("the tracestate that a request brought does not leave", async () => {
  const contexts = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(contexts);
  try {
    const parent = trace.setSpanContext(ROOT_CONTEXT, {
      traceId: "1".repeat(32),
      spanId: "2".repeat(16),
      traceFlags: 1,
      isRemote: true,
      traceState: createTraceState(`vendor=${MARKER}`),
    });
    const states = async (organizationId: string) =>
      (
        await exported(editionRule, () =>
          context.with(parent, () => modelCall({ organizationId })).then(() => {}),
        )
      ).map((span) => [span.spanContext().traceId, span.spanContext().traceState?.serialize()]);
    assert.deepEqual(await states(NO_TEXT), [["1".repeat(32), undefined]]);
    assert.deepEqual(await states(TEXT), [["1".repeat(32), `vendor=${MARKER}`]]);
  } finally {
    context.disable();
  }
});

test("a flush waits for the batch that the guard still holds, also when it fails itself", async () => {
  class FailsOnce extends InMemorySpanExporter {
    private failed = false;
    override export(...[spans, done]: Parameters<InMemorySpanExporter["export"]>): void {
      if (spans[0]?.name === "chat m" || this.failed) return super.export(spans, done);
      this.failed = true;
      done({ code: ExportResultCode.FAILED, error: new Error("refused") });
    }
  }
  const out = new FailsOnce();
  const answers: ((allowed: ReadonlySet<string>) => void)[] = [];
  const guard = new TextGuardExporter(out, {
    ...editionRule,
    loadRule: async () => () => new Promise((resolve) => void answers.push(resolve)),
  });
  const processor = guardedBatchProcessor(guard);
  const provider = new BasicTracerProvider({ spanProcessors: [processor] });
  const emit = (name: string) => {
    const span = provider.getTracer(MODEL_CALL_TRACER).startSpan(name);
    setSpanSubject(span, { organizationId: TEXT });
    span.end();
  };
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  // The first batch leaves the queue of the processor, and the guard waits for its answer.
  emit("chat m");
  const first = processor.forceFlush();
  await settled();
  emit("chat refused");
  const second = processor.forceFlush();
  await settled();
  let ended = false;
  const flushed = second.catch(() => {}).then(() => (ended = true));
  answers[1]?.(new Set([TEXT]));
  await settled();
  assert.equal(ended, false, "the flush still waits for the first batch");
  answers[0]?.(new Set([TEXT]));
  await flushed;
  assert.deepEqual(
    out.getFinishedSpans().map((span) => span.name),
    ["chat m"],
  );
  await first;
});

test("a batch asks once for all its organizations, and each span gets its own answer", async () => {
  const asked: string[][] = [];
  const made: ReadableSpan[] = [];
  const source = new BasicTracerProvider();
  for (const organizationId of [TEXT, NO_TEXT, TEXT]) {
    const span = source
      .getTracer(MODEL_CALL_TRACER)
      .startSpan("chat m", { attributes: { "gen_ai.input.messages": organizationId } });
    setSpanSubject(span, { organizationId });
    span.end();
    made.push(span as unknown as ReadableSpan);
  }
  const out = new InMemorySpanExporter();
  const guard = new TextGuardExporter(out, {
    ...editionRule,
    loadRule: async () => async (ids) => {
      asked.push([...ids]);
      return new Set([TEXT]);
    },
  });
  await new Promise<void>((resolve) => guard.export(made, () => resolve()));
  assert.deepEqual(asked, [[TEXT, NO_TEXT]]);
  assert.deepEqual(
    out.getFinishedSpans().map((span) => span.attributes["gen_ai.input.messages"]),
    [TEXT, undefined, TEXT],
  );
});

test("an exporter that throws is a failed export, reported once", async () => {
  const broken: SpanExporter = {
    export: () => {
      throw new Error("no exporter");
    },
    shutdown: async () => {},
  };
  const codes: ExportResultCode[] = [];
  await new Promise<void>((resolve) =>
    new TextGuardExporter(broken, editionRule).export([], (result) => {
      codes.push(result.code);
      resolve();
    }),
  );
  assert.deepEqual(codes, [ExportResultCode.FAILED]);
});
