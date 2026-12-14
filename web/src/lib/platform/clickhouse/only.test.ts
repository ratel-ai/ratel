import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { chMapOf, chTimeOf, numericText, pgJsonText, writeVersion } from "./only";

/**
 * The helpers of the builders of `telemetry.clickhouse.only` make the text Postgres makes, so a
 * built row is the row the read-back gives (`chTime`, `chMap`, `jsonb::text`, `numeric::text`):
 * each is compared with Postgres itself (PGlite).
 */

let pg: PGlite;

before(async () => {
  pg = await PGlite.create();
});

after(async () => {
  await pg.close();
});

async function one<T>(query: string, params: unknown[]): Promise<T> {
  const { rows } = await pg.query<{ v: T }>(query, params);
  return (rows[0] as { v: T }).v;
}

test("pgJsonText prints a value as Postgres prints its jsonb", async () => {
  const values: unknown[] = [
    { b: 1, a: "x", ccc: [1, 2, { z: null, y: true }], aa: { é: "ü", "\u0001": '\n\t"\\' } },
    { "gen_ai.request.temperature": 0.2, "app.name": "demo", n: -12.5, big: 12345678901 },
    ["a", 1, false, null, { k: [] }, {}],
    'text with "quotes" and a \u001f control',
    42,
    null,
    { "": 1, Z: 2, a: 3, "😀": 4, ab: 5, B: 6 },
  ];
  for (const value of values) {
    const expected = await one<string>("select ($1::jsonb)::text as v", [JSON.stringify(value)]);
    assert.equal(pgJsonText(value), expected, JSON.stringify(value));
  }
});

test("chMapOf gives the map chMap gives: a string as is, another value as its jsonb text", async () => {
  const value = { s: "plain", n: 1.5, b: true, o: { y: 2, x: 1 }, a: [1, "2"], z: null };
  const expected = await one<Record<string, string>>(
    `select (select coalesce(jsonb_object_agg(e.key, case jsonb_typeof(e.value)
        when 'string' then e.value #>> '{}' else e.value::text end), '{}'::jsonb)
      from jsonb_each($1::jsonb) as e) as v`,
    [JSON.stringify(value)],
  );
  assert.deepEqual(chMapOf(value), expected);
  assert.deepEqual(chMapOf(null), {});
});

test("numericText rounds and prints as numeric(p, 6) does", async () => {
  for (const value of [
    "0.0025",
    "1",
    "0",
    "-0.0000004",
    "0.0000005",
    "123.4567895",
    "1e-7",
    "2.5e3",
  ]) {
    const expected = await one<string>("select ($1::numeric(18, 6))::text as v", [value]);
    assert.equal(numericText(value, 6), expected, value);
  }
  assert.equal(numericText(0.25, 6), "0.250000");
  assert.equal(numericText(null, 6), null);
});

test("chTimeOf prints a time as chTime does, UTC with microseconds", async () => {
  const at = new Date(Date.UTC(2026, 11, 1, 10, 0, 7, 123));
  const expected = await one<string>(
    `select to_char(($1::timestamptz) at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') as v`,
    [at.toISOString()],
  );
  assert.equal(chTimeOf(at), expected);
  assert.equal(chTimeOf(at.toISOString()), expected);
});

test("writeVersion is the clock in microseconds and never goes back in a process", () => {
  const now = Date.now();
  const first = writeVersion(now);
  assert.ok(first >= now * 1000);
  const second = writeVersion(now - 60_000);
  assert.ok(second > first, "an earlier clock still gives a higher version");
  assert.ok(writeVersion() > second);
});
