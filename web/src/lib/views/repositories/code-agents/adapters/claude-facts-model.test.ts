import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { getConfig } from "@/config";
import { MODEL_CALL_TRACER } from "@/lib/contracts/self-telemetry";
import { onModelCall, setModelCallTracer } from "@/lib/platform/model-call";
import type { Candidate } from "../domain/candidates";
import {
  claudeFactsModel,
  DETECT_FEATURE,
  DETECT_MODEL,
  detectionRequest,
  requestFingerprint,
} from "./claude-facts-model";

const CANDIDATE: Candidate = {
  folder: "agents/customer-folder",
  language: "python",
  framework: "openai-agents",
  entryPoint: "agents/customer-folder/main.py",
  manifestPath: "agents/customer-folder/pyproject.toml",
  dockerfilePath: null,
  configPath: null,
};
const FILES = [
  { path: "agents/customer-folder/main.py", content: "SYSTEM = 'customer source'" },
  { path: "agents/customer-folder/tools.py", content: "def refund(): ..." },
];
const INPUT = { candidate: CANDIDATE, files: FILES };
const ANSWER = {
  name: "customer agent",
  model: "gpt-5.1",
  prompts: [{ name: "SYSTEM", text: "customer source" }],
  tools: [],
};

let exporter: InMemorySpanExporter;
let provider: BasicTracerProvider;
let savedFetch: typeof fetch;
let payers: string[];
let restores: Array<() => void>;

beforeEach(() => {
  exporter = new InMemorySpanExporter();
  provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  savedFetch = globalThis.fetch;
  payers = [];
  restores = [
    setModelCallTracer(provider.getTracer(MODEL_CALL_TRACER)),
    onModelCall((record) => payers.push(record.payer)),
  ];
});

afterEach(async () => {
  globalThis.fetch = savedFetch;
  for (const restore of restores) restore();
  await provider.shutdown();
});

/** The model on a Claude API that answers `text`, or refuses the request with `text` in its error. */
function modelAnswering(text: string, status = 200) {
  globalThis.fetch = (async () =>
    Response.json(
      status === 200
        ? {
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: DETECT_MODEL,
            content: [{ type: "text", text }],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 100, output_tokens: 20 },
          }
        : { type: "error", error: { type: "invalid_request_error", message: text } },
      { status },
    )) as typeof fetch;
  const model = claudeFactsModel(
    { anthropic: { ...getConfig().anthropic, backend: undefined, apiKey: "test" } },
    async () => ({}),
  );
  assert.ok(model);
  return model;
}

/** All that the call's one span exports. */
function exported(): string {
  const spans = exporter.getFinishedSpans();
  assert.equal(spans.length, 1);
  const { name, attributes, events, status, links, resource } = spans[0];
  return JSON.stringify({ name, attributes, events, status, links, resource: resource.attributes });
}

describe("the detection's model call", () => {
  test("Ratel pays, and its span has no source code, prompt or answer", async () => {
    const facts = await modelAnswering(JSON.stringify(ANSWER)).extract({
      projectId: "project-1",
      ...INPUT,
    });
    assert.deepEqual(facts, ANSWER);
    assert.deepEqual(payers, ["ratel"]);
    assert.doesNotMatch(exported(), /customer|gpt-5\.1|refund/);
    assert.deepEqual(exporter.getFinishedSpans()[0].attributes, {
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": "anthropic",
      "gen_ai.request.model": DETECT_MODEL,
      "gen_ai.agent.name": DETECT_FEATURE,
      "gen_ai.usage.input_tokens": 100,
      "gen_ai.usage.output_tokens": 20,
      "gen_ai.usage.cache_read.input_tokens": 0,
      "gen_ai.usage.cache_creation.input_tokens": 0,
    });
  });

  test("the span of a refused call has no source code either", async () => {
    const model = modelAnswering("customer source", 400);
    await assert.rejects(model.extract({ projectId: "project-1", ...INPUT }));
    assert.doesNotMatch(exported(), /customer/);
  });

  test("the error of an answer that is not JSON does not quote the answer", async () => {
    const model = modelAnswering("customer source");
    await assert.rejects(model.extract({ projectId: "project-1", ...INPUT }), (error: Error) => {
      assert.match(error.message, /JSON/);
      assert.doesNotMatch(`${error.stack} ${String(error.cause)}`, /customer/);
      return true;
    });
  });
});

describe("the fingerprint of the model input", () => {
  test("is equal for equal input, and changes with each part the message holds", () => {
    const { fingerprint } = modelAnswering("{}");
    const base = fingerprint(INPUT);
    assert.equal(fingerprint(structuredClone(INPUT)), base);
    const changed = [
      { ...INPUT, candidate: { ...CANDIDATE, folder: "agents/other" } },
      { ...INPUT, candidate: { ...CANDIDATE, language: "typescript" as const } },
      { ...INPUT, candidate: { ...CANDIDATE, framework: "langgraph" as const } },
      { ...INPUT, candidate: { ...CANDIDATE, entryPoint: "agents/customer-folder/app.py" } },
      { ...INPUT, files: [FILES[0], { ...FILES[1], path: "agents/customer-folder/t.py" }] },
      { ...INPUT, files: [FILES[0], { ...FILES[1], content: "def refund(): pass" }] },
      { ...INPUT, files: [FILES[0]] },
    ].map(fingerprint);
    assert.equal(new Set([base, ...changed]).size, changed.length + 1);
  });

  test("changes with the model, the system prompt, the schema and the call settings", () => {
    const request = detectionRequest(INPUT);
    const changed = [
      request,
      { ...request, model: "claude-other" },
      { ...request, system: `${request.system} Be brief.` },
      { ...request, max_tokens: 1 },
      { ...request, output_config: { ...request.output_config, effort: "high" as const } },
      {
        ...request,
        output_config: {
          ...request.output_config,
          format: { type: "json_schema" as const, schema: { type: "object" } },
        },
      },
    ].map(requestFingerprint);
    assert.equal(new Set(changed).size, changed.length);
  });
});
