import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRql, type RqlCompileOptions } from "../compile";
import { printed } from "./test-support";

/**
 * Custom span attributes (RTL-1775): spans store the values of the customer's own keys, so a
 * select reads them with no index. A filter or a group-by on one needs the trace-level index:
 * it goes through `properties['key']`, and a key that is not indexed is refused with the fix.
 */

const NOW = new Date("2026-11-25T12:00:00.000Z");
const PROPERTIES = { indexed: ["app.plan"], detected: ["app.market"] };

async function compiled(text: string, options: Partial<RqlCompileOptions> = {}) {
  const result = await compileRql(text, {
    now: NOW,
    content: "allowed",
    properties: PROPERTIES,
    ...options,
  });
  if (!result.ok) assert.fail(`${result.error.code}: ${result.error.message}`);
  return result;
}

async function refused(text: string, options: Partial<RqlCompileOptions> = {}) {
  const result = await compileRql(text, {
    now: NOW,
    content: "allowed",
    properties: PROPERTIES,
    ...options,
  });
  if (result.ok) assert.fail(`compiled: ${text}`);
  return result.error;
}

test("select reads a custom attribute with no index", async () => {
  for (const properties of [PROPERTIES, { indexed: [] }]) {
    const result = await compiled(
      "select trace_id, attributes['app.market'] as market from events order by market",
      { properties },
    );
    assert.ok(printed(result).params.includes("app.market"));
    assert.deepEqual(
      result.columns.map(({ name }) => name),
      ["trace_id", "market"],
    );
  }
});

test("a filter on a custom attribute that is not indexed is refused with the fix", async () => {
  const error = await refused(
    "select count(*) from events where attributes['app.market'] = 'public'",
  );
  assert.equal(error.code, "property_not_indexed");
  assert.equal(error.property, "app.market");
  assert.match(error.message, /app\.market/);
  assert.match(error.message, /WHERE/);
  assert.match(error.fix, /Settings > General > Trace properties/);
  assert.match(error.fix, /properties\['app\.market'\]/);
});

test("a group-by on a custom attribute that is not indexed is refused, by expression and by alias", async () => {
  for (const text of [
    "select attributes['app.market'], count(*) from events group by attributes['app.market']",
    "select attributes['app.market'] as market, count(*) from events group by market",
    "select attributes['app.market'] as market, count(*) from events group by 1",
    "select coalesce(attributes['app.market'], 'none') as market, count(*) from events group by market",
  ]) {
    const error = await refused(text);
    assert.equal(error.code, "property_not_indexed", text);
    assert.match(error.message, /GROUP BY/, text);
  }
});

test("HAVING on a custom attribute is refused too", async () => {
  const error = await refused(
    "select trace_id, count(*) from events group by trace_id having max(attributes['app.market']) = 'x'",
  );
  assert.equal(error.code, "property_not_indexed");
});

test("an indexed custom key in a filter points at properties['key']", async () => {
  const error = await refused("select count(*) from events where attributes['app.plan'] = 'pro'");
  assert.equal(error.code, "attribute_is_property");
  assert.match(error.fix, /properties\['app\.plan'\]/);
  const ok = await compiled(
    "select properties['app.plan'] as plan, count(*) from events where properties['app.plan'] = 'pro' group by plan",
  );
  assert.ok(printed(ok).params.includes("app.plan"));
});

test("Ratel's own keys and the safe keys filter and group as before", async () => {
  await compiled(
    "select attributes['gen_ai.tool.name'] as tool, count(*) from events where attributes['error.type'] = 'timeout' group by tool",
  );
});

test("a check of the shape alone accepts a filter on any key", async () => {
  await compiled("select count(*) from events where attributes['app.market'] = 'x'", {
    properties: "any",
  });
});

test("a filter or a group-by on a key no one can index is not refused: instrumentation and content keys", async () => {
  for (const key of [
    "mcp.method.name",
    "llm.model_name",
    "otel.status_code",
    "app.prompt",
    "input.value",
  ]) {
    for (const text of [
      `select count(*) from events where attributes['${key}'] = 'x'`,
      `select attributes['${key}'] as k, count(*) from events group by k`,
    ]) {
      const result = await compiled(text, { properties: { indexed: [] } });
      assert.ok(printed(result).params.includes(key), text);
    }
  }
});

test("a metadata key under an instrumentation prefix is the project's own: its filter needs an index", async () => {
  const error = await refused(
    "select count(*) from events where attributes['ai.telemetry.metadata.tenant'] = 'acme'",
  );
  assert.equal(error.code, "property_not_indexed");
  assert.equal(error.property, "ai.telemetry.metadata.tenant");
});
