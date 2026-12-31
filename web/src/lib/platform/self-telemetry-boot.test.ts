import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { trace } from "@opentelemetry/api";
import { logs } from "@opentelemetry/api-logs";
import { resolveConfig } from "@/config";
import { registerNodeInstrumentation as register } from "@/instrumentation-node";
import { composition } from "@/lib/composition/ports";
import { MODEL_CALL_TRACER, setSpanSubject } from "@/lib/contracts/self-telemetry";
import { MCP_TOOL_TRACER } from "@/lib/mcp/telemetry/export";
import type { StaticTelemetryEnvironment } from "@/lib/platform/otel/config";

const registerNodeInstrumentation = (
  env: Record<string, string>,
  statics: StaticTelemetryEnvironment,
) => register(resolveConfig({ env }), statics);

// What boot registers for the platform's own telemetry (`instrumentation-node.ts`), against a
// collector on this machine. The registration is once per process, so the unset cases run first.

const received: { path: string; body: string }[] = [];
let collector: Server;
let origin = "";

before(async () => {
  collector = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      received.push({ path: req.url ?? "", body: Buffer.concat(chunks).toString("utf8") });
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`;
});

after(async () => {
  collector.closeAllConnections();
  await new Promise((resolve) => collector.close(resolve));
});

const signalListeners = () => process.listenerCount("SIGTERM") + process.listenerCount("SIGINT");

function recordingSpan(): boolean {
  const span = trace.getTracer("self-telemetry-boot").startSpan("probe");
  const recording = span.isRecording();
  span.end();
  return recording;
}

async function warningsOf(run: () => Promise<unknown>): Promise<string[]> {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    await run();
  } finally {
    console.warn = original;
  }
  return warnings;
}

test("with the endpoints unset nothing is registered and nothing is exported", async () => {
  const listeners = signalListeners();
  const warnings = await warningsOf(async () => {
    assert.equal(await registerNodeInstrumentation({}, {}), undefined);
  });
  assert.deepEqual(warnings, []);
  assert.equal(recordingSpan(), false, "no tracer provider was registered");
  assert.equal(signalListeners(), listeners, "no signal handler was installed");
  assert.equal(received.length, 0);
});

test("one endpoint alone is a warning, and still nothing is registered", async () => {
  const warnings = await warningsOf(async () => {
    assert.equal(
      await registerNodeInstrumentation(
        { OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `${origin}/v1/traces` },
        {},
      ),
      undefined,
    );
  });
  assert.ok(warnings.some((warning) => warning.includes("logs exporter could not be resolved")));
  assert.equal(recordingSpan(), false);
  assert.equal(received.length, 0);
});

test("the emergency stop wins over both endpoints", async () => {
  assert.equal(
    await registerNodeInstrumentation(
      {
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `${origin}/v1/traces`,
        OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${origin}/v1/logs`,
        OTEL_SDK_DISABLED: "true",
      },
      {},
    ),
    undefined,
  );
  assert.equal(recordingSpan(), false);
});

test("with both endpoints set the process exports its traces and logs, and the flush sends them", async (t) => {
  const listeners = signalListeners();
  const environment = {
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `${origin}/v1/traces`,
    OTEL_EXPORTER_OTLP_TRACES_HEADERS: "authorization=Bearer t",
    OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${origin}/v1/logs`,
    OTEL_EXPORTER_OTLP_LOGS_HEADERS: "authorization=Bearer l",
    RATEL_SELF_TELEMETRY_API_KEY: "rtl_test",
    RATEL_SELF_TELEMETRY_MCP_API_KEY: "rtl_test",
    RATEL_SELF_TELEMETRY_ENDPOINT: `${origin}/ratel/v1/traces`,
  };
  const flush = await registerNodeInstrumentation(environment, {
    deploymentEnvironment: "staging",
  });
  assert.ok(flush);
  assert.equal(signalListeners(), listeners + 2, "SIGTERM and SIGINT flush before the exit");
  assert.equal(
    await registerNodeInstrumentation(environment, {}),
    flush,
    "a second call keeps the first registration",
  );

  trace.getTracer("self-telemetry-boot").startSpan("boot-test-span").end();
  // F447-2: as Next makes the span of the Slack callback.
  trace
    .getTracer("next.js")
    .startSpan("GET /api/integrations/slack/callback", {
      attributes: {
        "http.target": "/api/integrations/slack/callback?code=one-time-code&state=sealed-state",
        "http.route": "/api/integrations/slack/callback",
      },
    })
    .end();
  logs.getLogger("self-telemetry-boot").emit({ body: "boot-test-log" });
  // An edition's rule, as Cloud has one: both self-telemetry exports ask it.
  composition.telemetry.organizationsWithExportableText = async () => new Set(["org-text"]);
  t.after(() => {
    delete composition.telemetry.organizationsWithExportableText;
  });
  for (const tracer of [MODEL_CALL_TRACER, MCP_TOOL_TRACER]) {
    for (const organizationId of ["org-text", "org-no-text"]) {
      const span = trace.getTracer(tracer).startSpan(`${tracer} ${organizationId}`, {
        attributes: { "gen_ai.input.messages": `text of ${organizationId}` },
      });
      setSpanSubject(span, { organizationId });
      span.end();
    }
  }
  assert.equal(received.length, 0, "batched, not sent yet");

  await flush();
  const traces = received.find((request) => request.path === "/v1/traces");
  const logRecords = received.find((request) => request.path === "/v1/logs");
  assert.ok(traces?.body.includes("boot-test-span"));
  assert.ok(
    traces?.body.includes("/api/integrations/slack/callback"),
    "the callback's span is sent",
  );
  assert.doesNotMatch(received.map(({ body }) => body).join(), /one-time-code|sealed-state/);
  assert.ok(logRecords?.body.includes("boot-test-log"));
  const own = received.filter((request) => request.path === "/ratel/v1/traces");
  assert.equal(own.length, 2, "one request per export");
  for (const { body } of own) {
    assert.match(body, /text of org-text/);
    assert.match(body, /(model-calls|mcp) org-no-text/, "the span itself is sent");
    assert.doesNotMatch(body, /text of org-no-text/);
  }
  for (const request of [traces, logRecords]) {
    assert.ok(request?.body.includes("ratel-platform"), "the resource names this service");
    assert.ok(request?.body.includes("staging"), "and the deployment environment");
  }
});
