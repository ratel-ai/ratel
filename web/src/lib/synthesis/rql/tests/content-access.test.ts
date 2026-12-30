import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AGENT_DIMENSION,
  GEN_AI,
  RATEL,
  RATEL_EXPERIMENT,
  RATEL_PROMPT,
} from "@/lib/ingest/otlp/constants";
import { isContentFreeAttributeKey } from "@/lib/ingest/otlp/content-keys";
import { ARGUMENT_KEYS, RESULT_KEYS } from "@/lib/ingest/otlp/derive-tools";
import { compileRql, type RqlContentAccess, type RqlPageFilter } from "../compile";

const NOW = new Date("2026-11-24T12:00:00Z");

async function outcome(
  text: string,
  content: RqlContentAccess,
  filter?: RqlPageFilter,
  indexed: string[] = ["organization", "app.plan"],
) {
  const compiled = await compileRql(text, {
    now: NOW,
    content,
    properties: { indexed },
    ...(filter ? { filter } : {}),
  });
  if (compiled.ok) return "ok";
  if (compiled.error.code === "no_content_access") {
    assert.match(compiled.error.fix, /content reading in project Settings/);
    assert.ok(compiled.error.message);
  }
  return compiled.error.code;
}

const read = (key: string) => `select attributes['${key}'] as v from events`;

/** What each access answers: an unattended run reads no captured text, a withheld one also no key of the project's own. */
const KEYS: [string, { unattended: boolean; withheld: boolean }][] = [
  ["gen_ai.tool.name", { unattended: true, withheld: true }],
  ["gen_ai.request.model", { unattended: true, withheld: true }],
  ["gen_ai.prompt.name", { unattended: true, withheld: true }],
  ["ratel.prompt.version", { unattended: true, withheld: true }],
  ["error.type", { unattended: true, withheld: true }],
  ["mcp.server.name", { unattended: true, withheld: true }],
  ["service.version", { unattended: true, withheld: true }],
  ["deployment.environment.name", { unattended: true, withheld: true }],
  ["app.plan", { unattended: true, withheld: false }],
  ["gen_ai.tool.call.arguments", { unattended: false, withheld: false }],
  ["gen_ai.tool.call.arguments.city", { unattended: false, withheld: false }],
  ["gen_ai.tool.call.result", { unattended: false, withheld: false }],
  ["gen_ai.input.messages", { unattended: false, withheld: false }],
  ["gen_ai.input.messages.0.parts", { unattended: false, withheld: false }],
  ["gen_ai.prompt.0.role", { unattended: false, withheld: false }],
  ["gen_ai.prompt.template", { unattended: false, withheld: false }],
  ["ratel.search.query", { unattended: false, withheld: false }],
  ["ratel.experiment.query", { unattended: false, withheld: false }],
  ["ratel.wait.question", { unattended: false, withheld: false }],
  ["input.value", { unattended: false, withheld: false }],
  ["app.message", { unattended: false, withheld: false }],
  ["ai.response.toolCalls", { unattended: false, withheld: false }],
  ["ai.prompt.tools", { unattended: false, withheld: false }],
  ["gcp.vertex.agent.llm_request", { unattended: false, withheld: false }],
  ["gcp.vertex.agent.llm_response", { unattended: false, withheld: false }],
  ["tool_arguments.name", { unattended: false, withheld: false }],
  ["final_result", { unattended: false, withheld: false }],
  ["all_messages_events", { unattended: false, withheld: false }],
  ["gen_ai.input_messages", { unattended: false, withheld: false }],
  ["gen_ai.tool.parameters", { unattended: false, withheld: false }],
  ["gen_ai.choice", { unattended: false, withheld: false }],
  ["ratel.experiment.result_attrs", { unattended: false, withheld: false }],
  // A measure or a name of such a text is not the text.
  ["llm.usage.input_tokens", { unattended: true, withheld: false }],
  ["app.message_count", { unattended: true, withheld: false }],
  ["http.response.status_code", { unattended: true, withheld: false }],
];

for (const [key, reads] of KEYS)
  test(`attributes['${key}'] reads by the access of the run`, async () => {
    const said = (ok: boolean) => (ok ? "ok" : "no_content_access");
    assert.equal(await outcome(read(key), "allowed"), "ok");
    assert.equal(await outcome(read(key), "unattended"), said(reads.unattended));
    assert.equal(await outcome(read(key), "withheld"), said(reads.withheld));
  });

test("no key that ingest reads the payload of a tool call from reads without the access", async () => {
  for (const key of [...ARGUMENT_KEYS, ...RESULT_KEYS])
    for (const access of ["unattended", "withheld"] as const) {
      assert.equal(await outcome(read(key), access), "no_content_access", `${key}, ${access}`);
      const property = `select properties['${key}'] as v from events`;
      const said = await outcome(property, access, undefined, [key]);
      assert.equal(said, "no_content_access", `the property ${key}, ${access}`);
    }
});

test("each key of the conventions of Ratel that holds no captured text reads for every access", async () => {
  const keys = [GEN_AI, RATEL, RATEL_PROMPT, RATEL_EXPERIMENT, AGENT_DIMENSION]
    .flatMap((names) => Object.values(names))
    .filter((key) => !key.endsWith(".") && isContentFreeAttributeKey(key));
  assert.ok(keys.length > 40);
  for (const key of keys)
    for (const access of ["unattended", "withheld"] as const)
      assert.equal(await outcome(read(key), access), "ok", `${key}, ${access}`);
});

test("the whole attributes object is read only with the access", async () => {
  for (const text of [
    "select attributes from events",
    "select * from events",
    "select count(*) from events where attributes is null",
    "select a['gen_ai.tool.name'] from (select attributes as a from events) as s",
  ]) {
    assert.equal(await outcome(text, "unattended"), "no_content_access", text);
    assert.equal(await outcome(text, "withheld"), "no_content_access", text);
  }
  for (const text of ["select * from traces", "select trace_id, name, model from events"])
    assert.equal(await outcome(text, "withheld"), "ok", text);
});

test("properties and the page filter on them follow the project's own keys", async () => {
  const text = "select count(*) from traces where properties['organization'] = 'acme'";
  assert.equal(await outcome(text, "allowed"), "ok");
  assert.equal(await outcome(text, "unattended"), "ok");
  assert.equal(await outcome(text, "withheld"), "no_content_access");

  const count = "select count(*) from traces";
  for (const filter of [
    { properties: { organization: ["acme"] } },
    { withoutProperties: ["organization"] },
    { and: [{ and: [{ properties: { organization: ["acme"] } }] }] },
  ]) {
    assert.equal(await outcome(count, "allowed", filter), "ok");
    assert.equal(await outcome(count, "unattended", filter), "ok");
    assert.equal(await outcome(count, "withheld", filter), "no_content_access");
  }
  const plain = { models: ["m"], and: [{ status: "failed" as const }], properties: {} };
  assert.equal(await outcome(count, "withheld", plain), "ok");
});

test("a run that names no access reads no captured text", async () => {
  const compiled = await compileRql(read("gen_ai.tool.call.result"), { now: NOW } as never);
  assert.ok(!compiled.ok);
  assert.equal(compiled.error.code, "no_content_access");
});
