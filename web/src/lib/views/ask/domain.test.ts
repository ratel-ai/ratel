import assert from "node:assert/strict";
import { test } from "node:test";
import { RQL_LIMITS } from "@/lib/synthesis/rql/compile";
import {
  ASK_ANSWER_SCHEMA,
  buildAskRequest,
  checkCandidate,
  checkCandidates,
  mergeRepair,
  parseAskAnswer,
} from "./domain";
import { ASK_MAX_REFUSED_CHART, ASK_MAX_REFUSED_REASON, ASK_MODEL } from "./limits";
import { askCallUsd, standInAskModel } from "./model";

const NOW = new Date("2026-11-24T12:00:00Z");
const OPTIONS = {
  content: "allowed" as const,
  now: NOW,
  properties: ["plan"],
  range: { from: "2026-11-17T12:00:00Z", to: NOW.toISOString() },
};
const reasonOf = async (rql: string, chart: string) => {
  const checked = await checkCandidate({ title: "t", rql, chart }, OPTIONS);
  return checked.ok ? null : checked.refused.reason;
};

test("a widget is refused for a chart its columns cannot fill", async () => {
  assert.match(
    (await reasonOf("select model, count(*) as n from events group by model", "line")) ?? "",
    /time column/,
  );
  assert.match(
    (await reasonOf("select model, count(*) as n from events group by model", "number")) ?? "",
    /one row/,
  );
  assert.match((await reasonOf("select count(*) from traces", "pie")) ?? "", /not one of/);
  assert.equal(await reasonOf("select count(*) from traces", "number"), null);
});

test("a property that is not indexed is refused, an indexed one compiles", async () => {
  assert.equal(
    await reasonOf(
      "select properties['plan'] as plan, count(*) as n from traces group by plan",
      "bar",
    ),
    null,
  );
  assert.match(
    (await reasonOf(
      "select properties['region'] as r, count(*) as n from traces group by r",
      "bar",
    )) ?? "",
    /region/,
  );
});

test("an answer that is not the schema's JSON gives null", () => {
  assert.equal(parseAskAnswer("not json"), null);
  assert.equal(parseAskAnswer('{"widget": []}'), null);
  assert.deepEqual(parseAskAnswer('{"widgets": [{"title": 3}]}'), {
    widgets: [{ title: "", rql: "", chart: "" }],
    range: null,
  });
});

test("the local stand-in gives widgets that all compile", async () => {
  const context = { properties: [], widgets: [], otherWidgets: [], earlierAsks: [] };
  const request = buildAskRequest(
    { target: "dashboard", words: "w", range: OPTIONS.range },
    context,
  );
  const answer = await standInAskModel().complete(request);
  const checked = await checkCandidates(
    parseAskAnswer(answer.text)?.widgets ?? [],
    "dashboard",
    OPTIONS,
  );
  assert.deepEqual(checked.refused, []);
  assert.equal(checked.widgets.length, 4);
});

test("a draft follows the content access of the actor", async () => {
  const candidate = {
    title: "Results",
    rql: "select attributes['gen_ai.tool.call.result'] as result from events",
    chart: "table",
  };
  assert.ok((await checkCandidate(candidate, OPTIONS)).ok);
  const checked = await checkCandidate(candidate, { ...OPTIONS, content: "withheld" });
  assert.ok(!checked.ok);
  assert.match(checked.refused.reason, /content:read/);
});

const GOOD = { title: "Traces", rql: "select count(*) as n from traces", chart: "number" };
const BROKEN = { title: "Broken", rql: "select nothing from nowhere", chart: "bar" };
const FIX = {
  title: "Cost by model",
  rql: "select model, sum(cost_usd) as cost from events group by model",
  chart: "bar",
};

test("the repair round matches the refused widgets by order, not by title", async () => {
  const first = await checkCandidates([GOOD, BROKEN], "dashboard", OPTIONS);
  // The model renamed the fixed widget: it joins, and nothing stays refused.
  const renamed = await mergeRepair(first, [FIX], "dashboard", OPTIONS);
  assert.deepEqual(
    renamed.widgets.map(({ title }) => title),
    ["Traces", "Cost by model"],
  );
  assert.deepEqual(renamed.refused, []);
  // A repeat of a widget the draft has already is not added twice, and the broken one stays named.
  const repeated = await mergeRepair(first, [GOOD], "dashboard", OPTIONS);
  assert.deepEqual(
    repeated.widgets.map(({ title }) => title),
    ["Traces"],
  );
  assert.deepEqual(repeated.refused, first.refused);
  // A widget left out keeps its first reason, once, whatever the length of its title.
  const long = await checkCandidates([{ ...BROKEN, title: "x".repeat(120) }], "dashboard", OPTIONS);
  for (const answer of [[], [{ ...BROKEN, rql: "" }]]) {
    const kept = await mergeRepair(long, answer, "dashboard", OPTIONS);
    assert.equal(kept.refused.length, 1);
    assert.equal(kept.refused[0]?.reason, long.refused[0]?.reason);
  }
});

test("a draft never holds two widgets of the same RQL", async () => {
  const checked = await checkCandidates([GOOD, { ...GOOD, title: "Again" }], "dashboard", OPTIONS);
  assert.equal(checked.widgets.length, 1);
});

const RATE_AND_COUNT = {
  title: "Tool error rate by tool",
  rql: "select attributes['gen_ai.tool.name'] as tool, rate(status = 'error') as error_rate, count(*) as calls from events where type = 'tool_call' group by tool order by error_rate desc limit 20",
  chart: "bar",
};
const RATE_ONLY = {
  ...RATE_AND_COUNT,
  rql: "select attributes['gen_ai.tool.name'] as tool, rate(status = 'error') as error_rate from events where type = 'tool_call' group by tool order by error_rate desc limit 20",
};

test("a line or a bar with two measures goes to the repair round, a table may have them", async () => {
  assert.match((await reasonOf(RATE_AND_COUNT.rql, "bar")) ?? "", /one number column/);
  assert.match(
    (await reasonOf(
      "select time_bucket('1 day', started_at) as day, rate(has_error) as error_rate, count(*) as traces from traces group by day order by day",
      "line",
    )) ?? "",
    /one number column/,
  );
  assert.equal(await reasonOf(RATE_AND_COUNT.rql, "table"), null);
  assert.equal(await reasonOf(RATE_ONLY.rql, "bar"), null);
});

test("a rate and a count for a bar end as one measure, or as a table: never two measures on one scale", async () => {
  const first = await checkCandidates([RATE_AND_COUNT], "widget", OPTIONS);
  assert.deepEqual(first.widgets, []);
  assert.equal(first.refused.length, 1);
  // The repair round drops the count: the bar has one measure.
  const fixed = await mergeRepair(first, [RATE_ONLY], "widget", OPTIONS);
  assert.deepEqual(
    fixed.widgets.map(({ chart, query }) => [chart, query.text]),
    [["bar", RATE_ONLY.rql]],
  );
  // The repair round keeps both: the widget becomes a table of the same RQL.
  const kept = await mergeRepair(first, [RATE_AND_COUNT], "widget", OPTIONS);
  assert.deepEqual(
    kept.widgets.map(({ chart, query }) => [chart, query.text]),
    [["table", RATE_AND_COUNT.rql]],
  );
  assert.deepEqual(kept.refused, []);
});

test("the answer's range is kept when it is a range of the page, else none", () => {
  const answer = (range: unknown) => JSON.stringify({ widgets: [], range });
  assert.equal(parseAskAnswer(answer("14d"))?.range, "14d");
  assert.equal(parseAskAnswer(answer("30d"))?.range, "30d");
  for (const outside of ["2d", "", "last 14 days", 14, null, undefined])
    assert.equal(parseAskAnswer(answer(outside))?.range, null, String(outside));
});

test("the request asks for one number column in a line or a bar, and offers the page's ranges", () => {
  const request = buildAskRequest(
    { target: "dashboard", words: "w", range: OPTIONS.range },
    { properties: [], widgets: [], otherWidgets: [], earlierAsks: [] },
  );
  assert.match(request.system, /one number column/);
  assert.match(request.system, /rate/);
  assert.deepEqual(ASK_ANSWER_SCHEMA.properties.range.enum, ["", "7d", "14d", "30d", "3m", "12m"]);
});

test("a call of the ask model is priced at the published price of Claude Haiku 5.5", () => {
  // https://platform.claude.com/docs/en/about-claude/pricing (checked 2026-11-28): prompts up to
  // 100,000 tokens pay 0.10 USD per million input tokens and 0.50 USD per million output tokens.
  assert.equal(ASK_MODEL, "claude-haiku-5-5");
  const usd = (inputTokens: number, outputTokens: number) =>
    Math.round(askCallUsd(ASK_MODEL, { inputTokens, outputTokens }) * 1e9) / 1e9;
  assert.equal(usd(10_000, 0), 0.001);
  assert.equal(usd(0, 10_000), 0.005);
  // Over 100,000 prompt tokens the whole call pays 0.50 and 2.50 USD per million.
  assert.equal(usd(200_000, 10_000), 0.125);
});

test("a title keeps no control and no direction character, and has at most 80 characters", async () => {
  const titleOf = async (title: string) => {
    const checked = await checkCandidate(
      { title, rql: "select count(*) as n from traces", chart: "number" },
      OPTIONS,
    );
    return checked.ok ? checked.widget.title : null;
  };
  assert.equal(
    await titleOf("Traces\u202e per\u0000hour\n\u2066today\u200f\u2028 all\t\u001b[31m"),
    "Traces per hour today all [31m",
  );
  assert.equal(await titleOf(`${"\u202e".repeat(200)}Cost`), "Cost");
  assert.equal((await titleOf("\u0000".repeat(5_000) + "x".repeat(5_000)))?.length, 80);
  // A title of such characters only is no title: the widget gets its columns as the title.
  assert.equal(await titleOf("\u202e\u0007\u2069"), "n");
  // The title of a refused widget is checked the same way.
  const refused = await checkCandidate(
    { title: "Bro\u202eken\r\n", rql: "select", chart: "bar" },
    OPTIONS,
  );
  assert.equal(refused.ok ? null : refused.refused.title, "Broken");
});

test("a refused widget is kept with at most the longest RQL text, a short chart name and a short reason", async () => {
  const long = await checkCandidate(
    { title: "t", rql: `select ${"a".repeat(50_000)} from traces`, chart: "bar" },
    OPTIONS,
  );
  assert.equal(long.ok, false);
  if (long.ok) return;
  assert.equal(long.refused.rql.length, RQL_LIMITS.maxTextChars);
  assert.ok(long.refused.reason.length <= ASK_MAX_REFUSED_REASON);

  const chart = await checkCandidate(
    {
      title: "t",
      rql: "select count(*) from traces",
      chart: `pie\u202e\u2066${"x".repeat(50_000)}`,
    },
    OPTIONS,
  );
  assert.equal(chart.ok, false);
  if (chart.ok) return;
  assert.equal(chart.refused.chart, `pie${"x".repeat(ASK_MAX_REFUSED_CHART - 3)}`);
  assert.match(chart.refused.reason, /not one of/);
  assert.ok(chart.refused.reason.length <= ASK_MAX_REFUSED_REASON);
});
