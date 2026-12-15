import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { context, SpanStatusCode } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import {
  PERF_TRACER,
  perfLine,
  perfPrintEnabled,
  safeAttributes,
  setPerfPrinter,
  timed,
  UNNAMED_SPAN,
} from "@/lib/contracts/timing-spans";

const contextManager = new AsyncLocalStorageContextManager();
before(() => {
  context.setGlobalContextManager(contextManager.enable());
});
after(() => {
  context.disable();
});

const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length) restores.pop()?.();
});

function recorder() {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  return { exporter, tracer: provider.getTracer(PERF_TRACER) };
}

function quiet(lines: string[] = []) {
  restores.push(setPerfPrinter((line) => lines.push(line), false));
  return lines;
}

test("a mark is a span with its name on the perf tracer, and returns the work's value", async () => {
  quiet();
  const { exporter, tracer } = recorder();
  const value = await timed("console.scope", async () => 42, { tracer });
  assert.equal(value, 42);
  const [span] = exporter.getFinishedSpans();
  assert.equal(span?.name, "console.scope");
  assert.equal(span?.instrumentationScope.name, PERF_TRACER);
  assert.equal(span?.status.code, SpanStatusCode.UNSET);
});

test("marks nest under the request span, and under each other", async () => {
  quiet();
  const { exporter, tracer } = recorder();
  await tracer.startActiveSpan("GET /project/[projectId]", async (request) => {
    await timed(
      "console.scope",
      async () => {
        await Promise.all([
          timed("flag.enabled", async () => true, {
            tracer,
            attributes: { "flag.key": "rqlClickhouse" },
          }),
          timed("flag.enabled", async () => false, {
            tracer,
            attributes: { "flag.key": "rqlClickhouseShadow" },
          }),
        ]);
      },
      { tracer },
    );
    await timed("overview.layout", async () => null, { tracer });
    request.end();
  });
  const spans = exporter.getFinishedSpans();
  const byName = (name: string) => spans.filter((span) => span.name === name);
  const [request] = byName("GET /project/[projectId]");
  const [scope] = byName("console.scope");
  const [layout] = byName("overview.layout");
  const flags = byName("flag.enabled");
  assert.ok(request && scope && layout);
  assert.equal(flags.length, 2);
  assert.equal(scope.parentSpanContext?.spanId, request.spanContext().spanId);
  assert.equal(layout.parentSpanContext?.spanId, request.spanContext().spanId);
  for (const flag of flags) {
    assert.equal(flag.parentSpanContext?.spanId, scope.spanContext().spanId);
    assert.equal(flag.spanContext().traceId, request.spanContext().traceId);
  }
  assert.deepEqual(flags.map((flag) => flag.attributes["flag.key"]).sort(), [
    "rqlClickhouse",
    "rqlClickhouseShadow",
  ]);
});

test("a failure marks the span with the error's type only, and still throws", async () => {
  quiet();
  const { exporter, tracer } = recorder();
  class QueryError extends Error {}
  await assert.rejects(
    timed(
      "dashboard.widgets",
      async () => {
        throw new QueryError("select * from traces where ask = 'customer text'");
      },
      { tracer },
    ),
    QueryError,
  );
  const [span] = exporter.getFinishedSpans();
  assert.equal(span?.status.code, SpanStatusCode.ERROR);
  assert.equal(span?.status.message, undefined);
  assert.deepEqual(span?.attributes, { "error.type": "QueryError" });
  assert.equal(span?.events.length, 0, "no exception event: its message could hold customer text");
});

test("Next's redirect is recorded as the outcome without its target, not as an error", async () => {
  quiet();
  const { exporter, tracer } = recorder();
  const redirect = Object.assign(new Error("NEXT_REDIRECT"), {
    digest: "NEXT_REDIRECT;replace;/org/acme-secret-name;307;",
  });
  await assert.rejects(
    timed(
      "console.scope",
      async () => {
        throw redirect;
      },
      { tracer },
    ),
  );
  const [span] = exporter.getFinishedSpans();
  assert.equal(span?.status.code, SpanStatusCode.UNSET);
  assert.deepEqual(span?.attributes, { "perf.outcome": "NEXT_REDIRECT" });
});

test("no customer text: a name or a string attribute that is not an identifier is dropped", async () => {
  quiet();
  const { exporter, tracer } = recorder();
  await timed("Overview of Acme's agent", async () => null, {
    tracer,
    attributes: {
      "project.id": "0b8f7a7e-2b9c-4f7e-9f51-1b2c3d4e5f60",
      "flag.key": "evalGate",
      "widget.count": 6,
      cached: false,
      "project.name": "Acme support bot",
      "an ask": "x",
    },
  });
  const [span] = exporter.getFinishedSpans();
  assert.equal(span?.name, UNNAMED_SPAN);
  assert.deepEqual(span?.attributes, {
    "project.id": "0b8f7a7e-2b9c-4f7e-9f51-1b2c3d4e5f60",
    "flag.key": "evalGate",
    "widget.count": 6,
    cached: false,
  });
  assert.deepEqual(safeAttributes(undefined), {});
});

test("without a tracer provider the work still runs", async () => {
  quiet();
  assert.equal(await timed("traces.sessions", () => "sync"), "sync");
});

test("each mark prints one line when printing is on, none when it is off", async () => {
  const { tracer } = recorder();
  const lines: string[] = [];
  restores.push(setPerfPrinter((line) => lines.push(line), true));
  await timed("health.model", async () => null, { tracer });
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? "", /^\[perf\] health\.model \d+\.\d ms$/);

  const silent = quiet();
  await timed("health.model", async () => null, { tracer });
  assert.equal(silent.length, 0);
  assert.equal(perfLine("console.scope", 12.345), "[perf] console.scope 12.3 ms");
  assert.equal(
    perfLine("flag.enabled", 0.42, {
      "flag.key": "evalGate",
      "flag.subject": "organization:o-1",
    }),
    "[perf] flag.enabled 0.4 ms flag.key=evalGate flag.subject=organization:o-1",
  );
});

test("printing is on in development, unless logging.perfSpans says otherwise", () => {
  assert.equal(perfPrintEnabled(undefined, "development"), true);
  assert.equal(perfPrintEnabled(undefined, "production"), false);
  assert.equal(perfPrintEnabled(undefined, "test"), false);
  assert.equal(perfPrintEnabled(true, "production"), true);
  assert.equal(perfPrintEnabled(false, "development"), false);
});
