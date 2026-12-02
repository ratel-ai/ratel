import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { DispatchSuccess } from "@/lib/mcp/dispatch";
import { DAY_MS } from "@/lib/mcp/windows";
import { ATTRIBUTE_KEY_LIMITS, listAttributeKeys } from "@/lib/synthesis/traces/attribute-keys";
import { rqlOperations } from "./rql";
import { type Monitoring, monitoring, NOW, OTHER, PROJECT, personAuth } from "./test-support";

interface KeyRow {
  key: string;
  spans: number;
  share: number;
  types: Record<string, number>;
  distinctValues: number;
  values?: string[];
  valuesWithheld?: string;
}

interface Keys {
  summary: string;
  sample: { spans: number; cap: number; complete: boolean };
  count: number;
  keys: KeyRow[];
  read: string;
}

const HOUR_MS = 3_600_000;
let m: Monitoring;
let spans = 0;

/** One span of `project`, `hoursAgo` before `NOW`. */
function insertSpan(
  attributes: Record<string, unknown>,
  options: {
    project?: string;
    spanClass?: string;
    operation?: string | null;
    hoursAgo?: number;
  } = {},
) {
  spans += 1;
  const at = new Date(NOW.getTime() - (options.hoursAgo ?? 1) * HOUR_MS + spans);
  return m.client.query(
    `insert into otel_spans (id, project_id, trace_id, span_id, name, kind, span_class,
       operation_name, started_at, ended_at, duration_ms, status_code, attributes)
     values ($1, $2, $3, $4, 'span', 1, $5, $6, $7, $7, 1, 1, $8)`,
    [
      randomUUID(),
      options.project ?? PROJECT,
      "a".repeat(32),
      spans.toString(16).padStart(16, "0"),
      options.spanClass ?? "other",
      options.operation ?? null,
      at,
      JSON.stringify(attributes),
    ],
  );
}

async function keys(params: object = {}): Promise<Keys> {
  return m.data<Keys>("list_attribute_keys", params);
}

function row(data: Keys, key: string): KeyRow {
  const found = data.keys.find((candidate) => candidate.key === key);
  assert.ok(found, `${key} is not listed: ${data.keys.map((k) => k.key).join(", ")}`);
  return found;
}

before(async () => {
  m = await monitoring((deps) => rqlOperations(deps));
  // Two agent roots of one release, two model calls and one tool call.
  await insertSpan(
    { "service.version": "1.69.0", "gen_ai.conversation.id": "conversation-1" },
    { operation: "invoke_agent" },
  );
  await insertSpan(
    { "service.version": "1.69.0", "gen_ai.conversation.id": "conversation-2" },
    { operation: "invoke_agent" },
  );
  await insertSpan(
    { "service.version": "1.69.0", "gen_ai.response.finish_reasons": ["stop"] },
    { spanClass: "llm_call" },
  );
  await insertSpan(
    { "service.version": "1.69.0", "gen_ai.response.finish_reasons": ["aborted"] },
    { spanClass: "llm_call" },
  );
  await insertSpan(
    {
      "gen_ai.tool.name": "match-site",
      "gen_ai.tool.call.arguments": '{"email":"person@example.com"}',
    },
    { spanClass: "tool" },
  );
  // Another project, and a span before the default window.
  await insertSpan({ "other.project.key": "x" }, { project: OTHER });
  await insertSpan({ "old.key": "x" }, { hoursAgo: 48 });
});
after(() => m.client.close());

test("list_attribute_keys lists each key of the project's spans, the most frequent first", async () => {
  const data = await keys();
  assert.deepEqual(
    data.keys.map(({ key, spans: n }) => [key, n]),
    [
      ["service.version", 4],
      ["gen_ai.conversation.id", 2],
      ["gen_ai.response.finish_reasons", 2],
      ["gen_ai.tool.call.arguments", 1],
      ["gen_ai.tool.name", 1],
    ],
  );
  assert.equal(data.count, 5);
  assert.deepEqual(data.sample, {
    spans: 5,
    cap: ATTRIBUTE_KEY_LIMITS.sampleSpans,
    complete: true,
  });
  assert.equal(Object.keys(data)[0], "summary");
  assert.match(data.summary, /^5 attribute keys in 5 spans\./);
});

test("each key has its share of the sampled spans and the span types that carry it", async () => {
  const data = await keys();
  const version = row(data, "service.version");
  assert.equal(version.share, 0.8);
  assert.deepEqual(version.types, { agent_run: 2, llm_call: 2 });
  assert.deepEqual(row(data, "gen_ai.tool.name").types, { tool_call: 1 });
});

test("the result says how to read a key in RQL", async () => {
  const result = (await m.call("list_attribute_keys")) as DispatchSuccess;
  assert.ok(result.ok);
  assert.match((result.data as Keys).read, /attributes\['key'\]/);
  assert.match(result.hint ?? "", /run_rql/);
  assert.match(result.hint ?? "", /attributes\['service\.version'\]/);
});

test("a key whose values repeat shows its most frequent values, and an identifier shows none", async () => {
  const data = await keys();
  const version = row(data, "service.version");
  assert.equal(version.distinctValues, 1);
  assert.deepEqual(version.values, ["1.69.0"]);
  // Two conversations on two spans: no value repeats.
  const conversation = row(data, "gen_ai.conversation.id");
  assert.equal(conversation.distinctValues, 2);
  assert.equal(conversation.values, undefined);
  assert.equal(conversation.valuesWithheld, "values_do_not_repeat");
});

test("a key that holds captured text never shows a value", async () => {
  await insertSpan(
    {
      "gen_ai.tool.call.arguments": '{"email":"person@example.com"}',
      "gen_ai.input.messages": "the same ask",
      "app.user.email": "person@example.com",
    },
    { spanClass: "tool" },
  );
  await insertSpan(
    {
      "gen_ai.tool.call.arguments": '{"email":"person@example.com"}',
      "gen_ai.input.messages": "the same ask",
      "app.user.email": "person@example.com",
    },
    { spanClass: "tool" },
  );
  const result = (await m.call("list_attribute_keys")) as DispatchSuccess;
  const data = result.data as Keys;
  for (const key of ["gen_ai.tool.call.arguments", "gen_ai.input.messages", "app.user.email"]) {
    const withheld = row(data, key);
    assert.equal(withheld.values, undefined, key);
    assert.equal(withheld.valuesWithheld, "content", key);
  }
  assert.doesNotMatch(JSON.stringify(result), /person@example\.com|the same ask/);
});

test("a long value is cut", async () => {
  const long = "v".repeat(300);
  await insertSpan({ "ratel.long": long });
  await insertSpan({ "ratel.long": long });
  const [value] = row(await keys(), "ratel.long").values ?? [];
  assert.equal(value, `${"v".repeat(ATTRIBUTE_KEY_LIMITS.valueChars)}…`);
});

test("it reads the caller's project and the window only", async () => {
  const listed = (await keys()).keys.map(({ key }) => key);
  assert.ok(!listed.includes("other.project.key"));
  assert.ok(!listed.includes("old.key"));

  const wide = (await m.call("list_attribute_keys", {
    since: new Date(NOW.getTime() - 7 * DAY_MS).toISOString(),
  })) as DispatchSuccess;
  assert.ok(wide.ok);
  assert.ok((wide.data as Keys).keys.some(({ key }) => key === "old.key"));
  assert.ok(!(wide.data as Keys).keys.some(({ key }) => key === "other.project.key"));

  // A project key reads its own project only. A member reads the project that the call names.
  const keyed = await m.call("list_attribute_keys", { projectId: OTHER });
  assert.ok(!keyed.ok);
  assert.equal(keyed.error, "forbidden");
  const other = (await m.call(
    "list_attribute_keys",
    { projectId: OTHER },
    personAuth(),
  )) as DispatchSuccess;
  assert.ok(other.ok);
  assert.deepEqual(
    (other.data as Keys).keys.map(({ key }) => key),
    ["other.project.key"],
  );
});

test("the window defaults to 24 hours and is cut to 30 days", async () => {
  const day = (await m.call("list_attribute_keys")) as DispatchSuccess;
  assert.deepEqual(day.window, {
    since: new Date(NOW.getTime() - DAY_MS).toISOString(),
    until: NOW.toISOString(),
  });
  const year = (await m.call("list_attribute_keys", {
    since: new Date(NOW.getTime() - 365 * DAY_MS).toISOString(),
  })) as DispatchSuccess;
  assert.ok(year.ok);
  assert.deepEqual(year.window, {
    since: new Date(NOW.getTime() - 30 * DAY_MS).toISOString(),
    until: NOW.toISOString(),
  });
  assert.match(year.hint ?? "", /30 days/);
});

test("a row cap cuts the keys and marks the result truncated", async () => {
  const cut = (await m.call("list_attribute_keys", { limit: 2 })) as DispatchSuccess;
  assert.ok(cut.ok);
  assert.equal(cut.truncated, true);
  assert.deepEqual(
    (cut.data as Keys).keys.map(({ key }) => key),
    ["service.version", "gen_ai.tool.call.arguments"],
  );
  assert.match(cut.hint ?? "", /limit/);
  const whole = (await m.call("list_attribute_keys")) as DispatchSuccess;
  assert.ok(!whole.truncated);
});

test("the sample is the newest spans of the window, and the result says when it is not complete", async () => {
  const data = await listAttributeKeys(
    PROJECT,
    { since: new Date(NOW.getTime() - DAY_MS), until: NOW },
    m.db,
    { sampleSpans: 3, keys: 10 },
  );
  assert.deepEqual(data.sample, { spans: 3, cap: 3, complete: false });
  // The three newest spans are the two long ones and one tool call.
  assert.ok(data.keys.some(({ key }) => key === "ratel.long"));
  assert.ok(!data.keys.some(({ key }) => key === "service.version"));
});

test("a project with no span in the window gets an empty list", async () => {
  const data = await keys({ until: new Date(NOW.getTime() - 20 * DAY_MS).toISOString() });
  assert.deepEqual(data.keys, []);
  assert.equal(data.sample.spans, 0);
  assert.match(data.summary, /^No span in the window\./);
});
