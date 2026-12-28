import { createDrizzleMemoryStore } from "@/lib/agents/memory/store";
import { ch } from "@/lib/platform/clickhouse/read-sql";
import { getDb } from "@/lib/platform/db/client";
import type { Fact, ToolFigures } from "./checks";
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
export async function toolFigures(data: EvalData): Promise<ToolFigures[]> {
  const windows = await Promise.all([
    ...[7, 14, 30].map((days) => inWindows(data, days, toolsWithErrors)),
    Promise.all([
      toolsWithErrors(data, data.since(14), data.since(7)),
      toolsWithErrors(data, data.dayStart(14), data.dayStart(7)),
    ]),
  ]);
  const names = new Set(windows.flat(2).map(({ name }) => name));
  return [...names].sort().map((name) => ({
    name,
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
 * team, which the agent has in its prompt.
 */
export async function referenceFacts(
  data: EvalData,
  facts: readonly Fact[],
  tools: readonly ToolFigures[],
  text: string,
): Promise<string[]> {
  const [week, before, month] = await Promise.all([
    totals(inWindows(data, 7, runsBetween), inWindows(data, 7, costBetween)),
    totals(
      Promise.all([
        runsBetween(data, data.since(14), data.since(7)),
        runsBetween(data, data.dayStart(14), data.dayStart(7)),
      ]),
      Promise.all([
        costBetween(data, data.since(14), data.since(7)),
        costBetween(data, data.dayStart(14), data.dayStart(7)),
      ]),
    ),
    totals(inWindows(data, 30, runsBetween), inWindows(data, 30, costBetween)),
  ]);
  const days = await Promise.all(
    [0, 1, 2].map(async (ago) => {
      const [from, to] = [data.dayStart(ago), ago === 0 ? data.now : data.dayStart(ago - 1)];
      const [runs, cost] = [await runsBetween(data, from, to), await costBetween(data, from, to)];
      return `${from.toISOString().slice(0, 10)}: ${runs} runs, $${cost.toFixed(3)}`;
    }),
  );
  const memories = await createDrizzleMemoryStore(getDb()).list(data.projectId, null, data.now);
  const named = tools.filter(({ name }) => text.includes(name));
  return [
    ...facts.map(lineOf),
    `The time now is ${data.now.toISOString().slice(0, 16)}Z. A range has the values of the ways to cut a window.`,
    `Last 7 days: ${week}. The 7 days before: ${before}. Last 30 days: ${month}.`,
    `Days (UTC): ${days.join("; ")}.`,
    ...named.map(({ name, windows: [last7, , last30] }) =>
      [`Tool ${name}: last 7 days ${figuresOf(last7)}`, `last 30 days ${figuresOf(last30)}.`].join(
        "; ",
      ),
    ),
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

function rangeText([least, most]: Range, text: (value: number) => string = String): string {
  return text(least) === text(most) ? text(most) : `${text(least)} to ${text(most)}`;
}

const dollars = (value: number) => `$${value.toFixed(2)}`;
const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

async function totals(runs: Promise<number[]>, cost: Promise<number[]>) {
  return `${rangeText(rangeOf(await runs))} runs, ${rangeText(rangeOf(await cost), dollars)}`;
}

function figuresOf(window: ToolFigures["windows"][number] | undefined): string {
  if (!window) return "no calls";
  return `${rangeText(window.calls)} calls, ${rangeText(window.failed)} failed (${rangeText(window.rate, percent)})`;
}

function lineOf(fact: Fact): string {
  const or = (values: number | readonly number[], text: (value: number) => string) =>
    [...new Set([values].flat().map(text))].join(" or ");
  const short = (value: number) => String(Number(value.toFixed(3)));
  if ("number" in fact) return `Asked, ${fact.name}: ${or(fact.number, short)}`;
  if ("percent" in fact)
    return `Asked, ${fact.name}: ${or(fact.percent, (v) => `${v.toFixed(1)}%`)}`;
  if ("durationMs" in fact) return `Asked, ${fact.name}: ${Math.round(fact.durationMs)} ms`;
  if ("anyOf" in fact) return `Asked, ${fact.name}: ${fact.anyOf.join(" or ")}`;
  if ("list" in fact) return `Asked, ${fact.name}: ${fact.list.join(", ")}, and no other`;
  return `Asked: the tool ${fact.neverCalled} has no call`;
}
