import assert from "node:assert/strict";
import { test } from "node:test";
import { isContentAttributeKey } from "@/lib/ingest/otlp/content-keys";
import { ARGUMENT_KEYS, RESULT_KEYS } from "@/lib/ingest/otlp/derive-tools";
import { isContentNamedKey } from "@/lib/ingest/properties/keys";
import { compileRql, type RqlContentAccess, SAFE_ATTRIBUTE_KEYS } from "../compile";

const NOW = new Date("2026-11-24T12:00:00Z");

async function refusal(
  text: string,
  content: RqlContentAccess,
  indexed: readonly string[] | "any" = ["app.plan"],
) {
  const compiled = await compileRql(text, {
    now: NOW,
    content,
    properties: indexed === "any" ? "any" : { indexed },
  });
  return compiled.ok ? null : compiled.error;
}

const outcome = async (...args: Parameters<typeof refusal>) =>
  (await refusal(...args))?.code ?? "ok";
const read = (key: string) => `select attributes['${key}'] as v from events`;

test("each safe key reads for every access", async () => {
  for (const key of [...SAFE_ATTRIBUTE_KEYS, "gen_ai.tool.name", "error.type", "service.version"])
    for (const access of ["allowed", "withheld"] as const)
      assert.equal(await outcome(read(key), access), "ok", key);
});

test("the safe list is exact names, and none is a key that Ratel knows as captured text", () => {
  const payloads = new Set<string>([...ARGUMENT_KEYS, ...RESULT_KEYS]);
  for (const key of SAFE_ATTRIBUTE_KEYS) {
    assert.match(key, /^[a-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/, key);
    assert.ok(!isContentAttributeKey(key) && !payloads.has(key), key);
    // `llm.token_count.prompt` is the count of a prompt.
    assert.ok(!isContentNamedKey(key) || key.startsWith("llm.token_count."), key);
  }
});

// Known content, a new key of a known namespace, a key under a safe one, and an unknown key.
for (const key of [
  "gen_ai.tool.call.arguments",
  "gen_ai.input.messages",
  "gen_ai.tool.description",
  "gen_ai.some_new_key",
  "gen_ai.tool.name.detail",
  "GEN_AI.TOOL.NAME",
  "ratel.search.query",
  "ratel.tool.command",
  "ratel.some_new_key",
  "db.weaviate.query.raw.gql_query",
  "stream.response.toolCalls",
  "db.statement",
  "url.full",
  "error",
  "app.unindexed",
])
  test(`attributes['${key}'] needs content access`, async () => {
    assert.equal(await outcome(read(key), "allowed"), "ok");
    assert.equal(await outcome(read(key), "withheld"), "no_content_access");
    // A check with no project cannot tell that the key is indexed.
    assert.equal(await outcome(read(key), "withheld", "any"), "no_content_access");
  });

test("an indexed key reads as a property and as an attribute", async () => {
  for (const text of [
    read("app.plan"),
    "select properties['app.plan'] as v from events",
    "select count(*) from traces where properties['app.plan'] = 'pro'",
  ])
    assert.equal(await outcome(text, "withheld"), "ok", text);
  const property = "select properties['app.other'] as v from events";
  assert.equal(await outcome(property, "withheld"), "property_not_indexed");
});

test("a refusal names the key and what to do", async () => {
  const own = await refusal(read("app.other"), "withheld");
  assert.match(own?.message ?? "", /attributes\['app\.other'\]/);
  assert.match(own?.fix ?? "", /describe_rql_schema/);
  assert.match(own?.fix ?? "", /Index app\.other/);
  assert.match(own?.fix ?? "", /content reading.*content:read/);
  // A key that no one can index: the fix does not offer it.
  const content = await refusal(read("gen_ai.tool.call.result"), "withheld");
  assert.doesNotMatch(content?.fix ?? "", /Index/);
});

test("the whole attributes object is read only with the access", async () => {
  for (const text of [
    "select attributes from events",
    "select * from events",
    "select count(*) from events where attributes is null",
    "select a['gen_ai.tool.name'] from (select attributes as a from events) as s",
  ])
    assert.equal(await outcome(text, "withheld"), "no_content_access", text);
  for (const text of ["select * from traces", "select trace_id, name, model from events"])
    assert.equal(await outcome(text, "withheld"), "ok", text);
});

test("a run that names no access reads no captured text", async () => {
  const compiled = await compileRql(read("gen_ai.tool.call.result"), { now: NOW } as never);
  assert.ok(!compiled.ok);
  assert.equal(compiled.error.code, "no_content_access");
});
