import { createDrizzleMemoryStore } from "@/lib/agents/memory/store";
import { ch } from "@/lib/platform/clickhouse/read-sql";
import { getDb } from "@/lib/platform/db/client";
import type { Fact, ToolFigures, WeekPair } from "./checks";
import { type EvalData, spans } from "./data";

/** The figures of the seeded data: what the cases expect, and what an answer must not contradict. */

export type ToolRow = { name: string; calls: number; failed: number };

/** Reads a value over the runs that started in [from, to). */
type Between<T> = (data: EvalData, from: Date, to: Date) => Promise<T>;

/**
 * A value over "the last N days" in each reading that a person accepts: N times 24 hours (the
 * first one), or whole UTC days, with today as one more day, as one of the N, or not at all.
 */
export function inWindows<T>(data: EvalData, days: number, read: Between<T>): Promise<T[]> {
  return Promise.all([
    read(data, data.since(days), data.now),
    read(data, data.dayStart(days), data.now),
    read(data, data.dayStart(days - 1), data.now),
    read(data, data.dayStart(days), data.dayStart(0)),
  ]);
}

/** The same for "the 7 days before" the last 7. */
export function inWeekBefore<T>(data: EvalData, read: Between<T>): Promise<T[]> {
  return Promise.all([
    read(data, data.since(14), data.since(7)),
    read(data, data.dayStart(14), data.dayStart(7)),
    read(data, data.dayStart(13), data.dayStart(6)),
  ]);
}

/**
 * The runs of the two weeks as the Overview of the product compares them (`previousWindow`): the last
 * 7 days start at midnight and today is one of them, so the week before stops at the same time of its
 * last day. A whole week against a week that is not over would read as a drop each morning. It is a
 * pair: its week before is not correct next to another reading of the last 7 days.
 */
export async function runsUntilSameTime(data: EvalData): Promise<WeekPair> {
  const [last, before] = await Promise.all([
    runsBetween(data, data.dayStart(6), data.now),
    runsBetween(data, data.dayStart(13), data.since(7)),
  ]);
  return { last, before };
}

export const runsBetween: Between<number> = async (data, from, to) =>
  (await data.numbers(ch`SELECT uniqExact(trace_id) AS runs FROM ${spans(data, from, to)}`)).runs;

export const costBetween: Between<number> = async (data, from, to) =>
  (await data.numbers(ch`SELECT sum(cost_usd) AS cost FROM ${spans(data, from, to)}`)).cost;

export const costOfDay = (data: EvalData, daysAgo: number) =>
  costBetween(data, data.dayStart(daysAgo), data.dayStart(daysAgo - 1));

/** The number of runs that took more than `ms`. */
export function slowRuns(ms: number): Between<number> {
  return async (data, from, to) =>
    (
      await data.numbers(ch`SELECT count() AS runs FROM ${spans(data, from, to)}
        WHERE operation_name = 'invoke_agent' AND duration_ms > ${ms}`)
    ).runs;
}

/** The calls of each tool, and those that failed. */
export const toolsBetween: Between<ToolRow[]> = async (data, from, to) => {
  const rows = await data.rows<ToolRow>(
    ch`SELECT replaceOne(name, 'execute_tool ', '') AS name, count() AS calls, countIf(is_error = 1) AS failed
      FROM ${spans(data, from, to)} WHERE operation_name = 'execute_tool' GROUP BY name`,
  );
  return rows.map(({ name, calls, failed }) => ({
    name,
    calls: Number(calls),
    failed: Number(failed),
  }));
};

export function mostOf(tools: readonly ToolRow[], count: "calls" | "failed"): ToolRow {
  const [first, second] = [...tools].sort((a, b) => b[count] - a[count]);
  if (!first || first[count] === second?.[count]) {
    throw new Error(`No tool has the most ${count}: build the image with another seed.`);
  }
  return first;
}

export function find(tools: readonly ToolRow[], name: string): ToolRow {
  return tools.find((tool) => tool.name === name) ?? { name, calls: 0, failed: 0 };
}

export const namesOf = (tools: readonly ToolRow[]) => tools.map(({ name }) => name);
export const rateOf = ({ calls, failed }: ToolRow) => (calls === 0 ? 0 : failed / calls);

// — What an answer must not contradict ————————————————————————————————————————————————

/**
 * The calls of each tool in the windows that an answer can mean. A call fails with an error status
 * on its span, or with an error in its result: the tools of the product count one or both.
 */
export async function toolFigures(data: EvalData): Promise<(ToolFigures & { lines: string[] })[]> {
  const windows = await Promise.all([
    ...[7, 14, 30].map((days) => inWindows(data, days, toolsWithErrors)),
    inWeekBefore(data, toolsWithErrors),
  ]);
  const names = new Set(windows.flat(2).map(({ name }) => name));
  return [...names].sort().map((name) => ({
    name,
    lines: ["last 7 days", "last 14 days", "last 30 days", "the 7 days before"].map((window, at) =>
      callsLine(window, windows[at]?.[0]?.find((tool) => tool.name === name) ?? none(name)),
    ),
    windows: windows.map((readings) => {
      const rows = readings.map((tools) => tools.find((tool) => tool.name === name) ?? none(name));
      const failed = rows.flatMap((row) => [row.failed, row.errors]);
      const rates = rows.flatMap((row) => [rateOf(row), rateOf({ ...row, failed: row.errors })]);
      return {
        calls: rangeOf(rows.map(({ calls }) => calls)),
        failed: rangeOf(failed),
        rate: rangeOf(rates),
      };
    }),
  }));
}

/**
 * The reference facts of a run, one line each, for the judge and for a person: the facts of the
 * case, the totals of the project, the calls of each tool that the text names, and the memory of the
 * team, which the agent has in its prompt. One value for each window first: a judge compares a value
 * better than a range.
 */
export async function referenceFacts(
  data: EvalData,
  facts: readonly Fact[],
  tools: readonly (ToolFigures & { lines: string[] })[],
  text: string,
): Promise<string[]> {
  const [weekRuns, weekCost, beforeRuns, beforeCost, monthRuns, monthCost] = await Promise.all([
    inWindows(data, 7, runsBetween),
    inWindows(data, 7, costBetween),
    inWeekBefore(data, runsBetween),
    inWeekBefore(data, costBetween),
    inWindows(data, 30, runsBetween),
    inWindows(data, 30, costBetween),
  ]);
  const days = await Promise.all(
    [0, 1, 2].map(async (ago) => {
      const [from, to] = [data.dayStart(ago), ago === 0 ? data.now : data.dayStart(ago - 1)];
      const [runs, cost] = [await runsBetween(data, from, to), await costBetween(data, from, to)];
      return `On ${from.toISOString().slice(0, 10)}${ago === 0 ? " (today, until now)" : ""}: ${runs} runs, $${cost.toFixed(3)}.`;
    }),
  );
  const failed = await data.numbers<"runs" | "withFailedCall">(
    ch`SELECT uniqExactIf(trace_id, operation_name = 'invoke_agent') AS runs,
        uniqExactIf(trace_id, operation_name = 'execute_tool') AS withFailedCall
      FROM ${spans(data, data.since(30))} WHERE is_error = 1`,
  );
  const memories = await createDrizzleMemoryStore(getDb()).list(data.projectId, null, new Date());
  return [
    ...facts.map(lineOf),
    `Last 7 days: ${totals(weekRuns, weekCost)}.`,
    `The 7 days before: ${totals(beforeRuns, beforeCost)}.`,
    `Last 30 days: ${totals(monthRuns, monthCost)}.`,
    ...days,
    `Last 30 days: ${failed.runs} runs failed as a whole. ${failed.withFailedCall} runs have a failed tool call.`,
    ...tools
      .filter(({ name }) => text.includes(name))
      .map(({ name, lines }) => `Tool ${name}: ${lines[0]}; ${lines[2]}.`),
    ...memories.map(({ content }) => `The team noted: ${content}`),
  ];
}

type ErrorRow = ToolRow & {
  /** The calls with an error status or an error in the result. */
  errors: number;
};

const toolsWithErrors: Between<ErrorRow[]> = async (data, from, to) => {
  const [tools, errors] = await Promise.all([
    toolsBetween(data, from, to),
    data.rows<{ name: string; errors: string }>(
      ch`SELECT tool_id AS name, count() AS errors FROM trace_events FINAL
        WHERE project_id = ${data.projectId} AND type = 'invoke_error'
          AND event_time >= ${from} AND event_time < ${to} GROUP BY name`,
    ),
  ]);
  return tools.map((tool) => ({
    ...tool,
    errors: Number(errors.find(({ name }) => name === tool.name)?.errors ?? 0),
  }));
};

const none = (name: string): ErrorRow => ({ name, calls: 0, failed: 0, errors: 0 });

type Range = readonly [least: number, most: number];

const rangeOf = (values: readonly number[]): Range => [Math.min(...values), Math.max(...values)];

/** The first reading, then the others: they are correct too. */
function totals(runs: readonly number[], cost: readonly number[]): string {
  const [first, ...others] = runs.map((count, at) => `${count} runs, $${cost[at]?.toFixed(2)}`);
  const rest = [...new Set(others)].filter((text) => text !== first);
  return rest.length === 0 ? `${first}` : `${first} (in whole UTC days: ${rest.join(", or ")})`;
}

function callsLine(window: string, { calls, failed, errors }: ErrorRow): string {
  const rate = (count: number) => `${((calls === 0 ? 0 : count / calls) * 100).toFixed(1)}%`;
  const also =
    errors === failed ? "" : `, or ${errors} (${rate(errors)}) with the errors in a result`;
  return `${window} ${calls} calls, ${failed} failed (${rate(failed)})${also}`;
}

/** The line of an expected fact, for the judge. */
export function lineOf(fact: Fact): string {
  const or = (values: number | readonly number[], text: (value: number) => string) =>
    [...new Set([values].flat().map(text))].join(" or ");
  const short = (value: number) => String(Number(value.toFixed(3)));
  if ("number" in fact) {
    const pair = fact.orPair
      ? `, or ${fact.orPair.before} until the same time of day, only with ${fact.orPair.last} for the last 7 days`
      : "";
    return `Asked, ${fact.name}: ${or(fact.number, short)}${pair}`;
  }
  if ("percent" in fact)
    return `Asked, ${fact.name}: ${or(fact.percent, (v) => `${v.toFixed(1)}%`)}`;
  if ("durationMs" in fact)
    return `Asked, ${fact.name}: ${or(fact.durationMs, (v) => `${Math.round(v)} ms`)}`;
  if ("hour" in fact) return `Asked, ${fact.name}: ${String(fact.hour).padStart(2, "0")}:00 UTC`;
  if ("anyOf" in fact) return `Asked, ${fact.name}: ${fact.anyOf.join(" or ")}`;
  if ("list" in fact) return `Asked, ${fact.name}: ${fact.list.join(", ")}, and no other`;
  return `Asked: the tool ${fact.neverCalled} has no call`;
}
