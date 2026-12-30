import assert from "node:assert/strict";
import { test } from "node:test";
import { compileRql } from "../compile";
import {
  rankRqlCompletions,
  rqlCompletions,
  rqlEditorData,
  rqlKeyColumnAt,
  rqlKeysToIndex,
} from "../domain/editor";
import { NO_USAGE } from "../domain/usage";

/**
 * The keys the RQL field offers inside `properties['` and `attributes['`, and the keys of a text
 * that must be indexed first (the note under the field).
 */

const at = (text: string, data = rqlEditorData()) => {
  const pos = text.indexOf("|");
  return rqlCompletions(text.replace("|", ""), pos, true, data);
};
const labels = (text: string, data = rqlEditorData()) =>
  at(text, data)?.options.map((option) => option.label) ?? null;

test("attributes is offered on events only; properties only on a table that has them", () => {
  assert.ok(!labels("select | from traces")?.includes("attributes"));
  assert.ok(!labels("select count(*) from traces where |")?.includes("attributes"));
  assert.ok(labels("select | from traces")?.includes("properties"));
  assert.ok(labels("select | from events")?.includes("attributes"));
  assert.ok(!labels("select | from sessions")?.includes("properties"));
  // No table yet: every column of every table is offered, and so are both.
  assert.ok(labels("select |")?.includes("attributes"));
});

const PROJECT = rqlEditorData({ indexed: ["organization", "plan"], detected: ["tenant"] }, [
  "gen_ai.request.model",
  "plan",
  "customer_tier",
  "service.version",
  "ai.telemetry.metadata.team",
]);

test("inside properties[' every key: the indexed ones, then the detected ones marked to index", () => {
  const found = at("select count(*) from traces where properties['pl|", PROJECT);
  assert.equal(found?.from, "select count(*) from traces where properties['".length);
  assert.deepEqual(
    found?.options.map(({ label, needsIndex }) => [label, needsIndex ?? null]),
    [
      ["organization", null],
      ["plan", null],
      ["tenant", "always"],
    ],
  );
  const tenant = found?.options.find(({ label }) => label === "tenant");
  assert.match(tenant?.info ?? "", /index/i);
});

test("picking a key writes it, closes the quote and the bracket, and fixes a wrong quote", () => {
  for (const quote of ["'", '"', "‘", "’"]) {
    const text = `select properties[${quote}or| from traces`;
    const found = at(text, PROJECT);
    const start = text.indexOf(quote);
    assert.deepEqual(
      found?.options[0]?.apply,
      { from: start, to: start + 3, insert: "'organization']" },
      quote,
    );
  }
  // A key already closed: the old key, its quote and its bracket are replaced.
  const closed = at("select properties['or|g'] from traces", PROJECT);
  assert.deepEqual(closed?.options[0]?.apply, {
    from: 18,
    to: "select properties['org']".length,
    insert: "'organization']",
  });
});

test("no key list on a table without properties, nor with no key to offer", () => {
  assert.equal(at("select properties['| from sessions", PROJECT), null);
  assert.equal(at("select properties['| from traces"), null);
  // A bracket with no quote yet is still the person's own.
  assert.equal(at("select properties[| from traces", PROJECT), null);
});

test("inside attributes[' on events: the span keys, a custom key that is not indexed marked", () => {
  const found = at("select attributes['| from events", PROJECT);
  assert.deepEqual(
    found?.options.map(({ label, needsIndex }) => [label, needsIndex ?? null]),
    [
      // Ratel's own key and an instrumentation key: no one indexes them.
      ["gen_ai.request.model", null],
      // Indexed: a filter reads it as properties['plan'].
      ["plan", null],
      ["customer_tier", "filter"],
      // A standard key: the check does not refuse a filter on it.
      ["service.version", null],
      ["ai.telemetry.metadata.team", "filter"],
    ],
  );
  assert.match(
    found?.options.find(({ label }) => label === "customer_tier")?.info ?? "",
    /where and group by/,
  );
  // The ranking keeps the order of the read.
  assert.ok(found);
  assert.deepEqual(
    rankRqlCompletions("select attributes[' from events", found, NO_USAGE).map(
      ({ label }) => label,
    ),
    found.options.map(({ label }) => label),
  );
  // Typed before FROM: the table is not known yet, the keys are offered.
  assert.equal(at("select attributes['cus|", PROJECT)?.options.length, 5);
  // Only events has attributes.
  assert.equal(at("select attributes['| from traces", PROJECT), null);
});

const NOW = new Date("2026-11-25T12:00:00.000Z");
const PROPS = { indexed: ["organization", "plan"], detected: ["tenant", "region"] };

test("the keys of a text to index: a detected property anywhere, once, in the order of the text", () => {
  assert.deepEqual(
    rqlKeysToIndex(
      "select properties['region'], properties['tenant'], count(*) from traces where properties['tenant'] = 'a' and properties['plan'] = 'b' group by 1, 2",
      PROPS,
    ),
    [
      { key: "region", as: "property" },
      { key: "tenant", as: "property" },
    ],
  );
  // Indexed, unseen, a column property, in a string or a comment: none to index.
  assert.deepEqual(
    rqlKeysToIndex(
      "select properties['organization'], properties['nope'], properties['user'] from traces -- properties['tenant']\nwhere service_name = 'properties[''tenant'']'",
      PROPS,
    ),
    [],
  );
});

test("the keys of a text to index: a custom attribute in where, group by or having, not in a select", () => {
  const keys = (text: string) => rqlKeysToIndex(text, PROPS).map(({ key, as }) => `${as}:${key}`);
  assert.deepEqual(keys("select attributes['customer_tier'] from events"), []);
  assert.deepEqual(keys("select count(*) from events where attributes['customer_tier'] = 'gold'"), [
    "attribute:customer_tier",
  ]);
  assert.deepEqual(
    keys(
      "select attributes['app.feature'], count(*) from events group by attributes['app.feature']",
    ),
    ["attribute:app.feature"],
  );
  assert.deepEqual(
    keys(
      "select model, count(*) from events group by model having max(attributes['app.feature']) = 'x'",
    ),
    ["attribute:app.feature"],
  );
  // Read through an alias or a position of a select item.
  assert.deepEqual(
    keys("select attributes['app.feature'] as feature, count(*) from events group by feature"),
    ["attribute:app.feature"],
  );
  assert.deepEqual(keys("select count(*), attributes['app.feature'] from events group by 2"), [
    "attribute:app.feature",
  ]);
  // ORDER BY is no filter; an indexed key and a key no one indexes are not listed.
  assert.deepEqual(
    keys(
      "select attributes['app.feature'] as f from events where attributes['plan'] = 'a' and attributes['gen_ai.request.model'] = 'b' order by f",
    ),
    [],
  );
  // A subquery has its own select items and clauses.
  assert.deepEqual(
    keys(
      "select f, count(*) from (select attributes['app.feature'] as f from events where attributes['customer_tier'] = 'a') as s group by f",
    ),
    ["attribute:customer_tier"],
  );
});

test("the note agrees with the compiler: a text with a key to index is refused for that key", async () => {
  const texts = [
    "select properties['tenant'] from traces",
    "select count(*) from traces where properties['region'] = 'eu'",
    "select properties['organization'], count(*) from traces group by 1",
    "select attributes['customer_tier'] from events",
    "select count(*) from events where attributes['customer_tier'] = 'gold'",
    "select attributes['app.feature'] as feature, count(*) from events group by feature",
    "select count(*), attributes['app.feature'] from events group by 2",
    "select model, count(*) from events group by model having max(attributes['app.feature']) = 'x'",
    "select attributes['app.feature'] as f from events where attributes['plan'] = 'a' order by f",
    "select count(*) from events where attributes['gen_ai.request.model'] = 'b'",
  ];
  for (const text of texts) {
    const keys = rqlKeysToIndex(text, PROPS);
    const result = await compileRql(text, { now: NOW, content: "allowed", properties: PROPS });
    const refusal = result.ok ? null : result.error;
    if (keys.length === 0) assert.notEqual(refusal?.code, "property_not_indexed", text);
    else {
      assert.equal(refusal?.code, "property_not_indexed", text);
      assert.equal(refusal?.property, keys[0]?.key, text);
    }
  }
});

test("the column whose key is being typed at the cursor, if any", () => {
  assert.equal(rqlKeyColumnAt('select attributes["gen', 22), "attributes");
  assert.equal(rqlKeyColumnAt("select properties['a", 20), "properties");
  assert.equal(rqlKeyColumnAt("select properties['a'] ", 23), null);
  assert.equal(rqlKeyColumnAt("select attributes[", 18), null);
});
