import type { ClickHouseClient } from "@clickhouse/client";
import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import { type ChSql, ch, or as chOr, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { traceTurnOutcomes } from "@/lib/readings/trace-signals/schema";
import { catalogFingerprints } from "@/lib/synthesis/quality/schema";
import {
  type ChangeFacts,
  type DecisionNumbers,
  type NowAndNormal,
  type PlaceTallies,
  type RuleLevel,
  tally,
} from "./decide";
import type { HarnessDb } from "./queries";
import type { ApprovedRule } from "./rules";
import { NEW_TOOL_DAYS } from "./thresholds";
import { testTraces } from "./track";

/** The numbers that `decide.ts` reads: from the scores and the traces in ClickHouse, and the ledger. */

export type Period = { from: Date; to: Date };
export type Periods = { recent: Period; normal: Period };
export type FactsDeps = {
  db: HarnessDb;
  client: () => Promise<ClickHouseClient>;
  /** The names of the topics of the project, by id. */
  topicNames: (projectId: string) => Promise<ReadonlyMap<string, string>>;
};
type Rule = ApprovedRule["scorer"];

const TOP_PLACES = 200;
const DAY_MS = 86_400_000;

/** The traces of a period, by the time that they started. */
const within = (column: string, { from, to }: Period): ChSql =>
  ch`${raw(column)} >= ${from} AND ${raw(column)} < ${to}`;

/** The pass-or-fail results of the rules in the period, with only live tasks. */
async function scoresIn(
  projectId: string,
  rules: readonly Rule[],
  period: Period,
  db: HarnessDb,
): Promise<ChSql | null> {
  // A rule that changed asks another question, so only its results since then count.
  const same = chOr(
    ...rules.map(
      ({ id, updatedAt }) => ch`(scorer_id = ${id} AND trace_started_at >= ${updatedAt})`,
    ),
  );
  if (!same) return null;
  const tests = await testTraces(projectId, period.from, period.to, db);
  return ch`FROM scores FINAL
    WHERE project_id = ${projectId} AND passed IS NOT NULL AND ${same}
      AND ${within("trace_started_at", period)}
      ${tests.length > 0 ? ch`AND trace_id NOT IN ${tests}` : raw("")}`;
}

type Count = { runs: number | string; passes: number | string };
const counted = (row: Count | undefined) => tally(Number(row?.runs ?? 0), Number(row?.passes ?? 0));

/** The level of each rule now and in its normal period. */
export async function ruleLevels(
  projectId: string,
  rules: readonly Rule[],
  { recent, normal }: Periods,
  { db, client }: FactsDeps,
): Promise<RuleLevel[]> {
  const scores = await scoresIn(projectId, rules, { from: normal.from, to: recent.to }, db);
  if (!scores) return [];
  const rows = await chRows<Count & { scorer_id: string; is_recent: number | boolean }>(
    await client(),
    ch`SELECT scorer_id, trace_started_at >= ${recent.from} AS is_recent,
        toInt64(count()) AS runs, toInt64(countIf(passed)) AS passes
      ${scores} GROUP BY scorer_id, is_recent`,
  );
  return rules.map(({ id, name }) => {
    const side = (isRecent: boolean) =>
      counted(
        rows.find((row) => row.scorer_id === id && Boolean(Number(row.is_recent)) === isRecent),
      );
    return { id, name, recent: side(true), normal: side(false) };
  });
}

export type QualityDay = { day: string; tasks: number; passed: number };

/** The scored tasks of each UTC day with one, the oldest first. A task passes when each rule passed. */
export async function qualityByDay(
  projectId: string,
  rules: readonly Rule[],
  period: Period,
  { db, client }: Pick<FactsDeps, "db" | "client">,
): Promise<QualityDay[]> {
  const scores = await scoresIn(projectId, rules, period, db);
  if (!scores) return [];
  const rows = await chRows<Count & { day: string }>(
    await client(),
    ch`SELECT toString(day) AS day, toInt64(count()) AS runs, toInt64(countIf(ok)) AS passes
      FROM (
        SELECT trace_id, toDate(min(trace_started_at), 'UTC') AS day, min(passed) AS ok
        ${scores} GROUP BY trace_id
      )
      GROUP BY day ORDER BY day`,
  );
  return rows.map(({ day, runs, passes }) => ({
    day,
    tasks: Number(runs),
    passed: Number(passes),
  }));
}

/** The scored tasks of a period by topic and by tool. A task passes when each of the rules passed. */
export async function placesIn(
  projectId: string,
  rules: readonly Rule[],
  period: Period,
  { db, client, topicNames }: FactsDeps,
): Promise<PlaceTallies> {
  const scores = await scoresIn(projectId, rules, period, db);
  if (!scores) return { total: tally(0, 0), places: [] };
  const tasks = ch`(SELECT trace_id, min(passed) AS ok ${scores} GROUP BY trace_id)`;
  const read = await client();
  const by = (table: "trace_tasks" | "traces", column: "tasks" | "tools") =>
    chRows<Count & { key: string }>(
      read,
      ch`SELECT arrayJoin(p.${raw(column)}) AS key, toInt64(count()) AS runs,
          toInt64(countIf(s.ok)) AS passes
        FROM ${tasks} AS s
        INNER JOIN (
          SELECT trace_id, ${raw(column)} FROM ${raw(table)} FINAL WHERE project_id = ${projectId}
        ) AS p ON p.trace_id = s.trace_id
        GROUP BY key ORDER BY runs DESC, key LIMIT ${raw(String(TOP_PLACES))}`,
    );
  const [totals, topics, tools, names] = await Promise.all([
    chRows<Count>(
      read,
      ch`SELECT toInt64(count()) AS runs, toInt64(countIf(ok)) AS passes FROM ${tasks}`,
    ),
    by("trace_tasks", "tasks"),
    by("traces", "tools"),
    topicNames(projectId),
  ]);
  return {
    total: counted(totals[0]),
    places: [
      ...topics.map((row) => ({
        kind: "topic" as const,
        key: row.key,
        name: names.get(row.key) ?? row.key,
        ...counted(row),
      })),
      ...tools.map((row) => ({
        kind: "tool" as const,
        key: row.key,
        name: row.key,
        ...counted(row),
      })),
    ],
  };
}

/** What changed in the agent itself: its tool errors, its models and its tools. */
export async function changesIn(
  projectId: string,
  periods: Periods,
  { db, client }: FactsDeps,
): Promise<ChangeFacts> {
  const { recent, normal } = periods;
  const all = { from: normal.from, to: recent.to };
  const tests = await testTraces(projectId, all.from, all.to, db);
  const live = tests.length > 0 ? ch`AND trace_id NOT IN ${tests}` : raw("");
  const isRecent = ch`started_at >= ${recent.from}`;
  // A new tool stays the likely cause for longer than the recent days.
  const isSinceTool = ch`started_at >= ${new Date(recent.to.getTime() - NEW_TOOL_DAYS * DAY_MS)}`;
  const read = await client();
  type Named = { key: string; is_recent: number | boolean; tasks: number | string };
  const using = (column: "models" | "tools", isNow: ChSql) =>
    chRows<Named>(
      read,
      ch`SELECT arrayJoin(arrayDistinct(${raw(column)})) AS key, ${isNow} AS is_recent,
          toInt64(count()) AS tasks
        FROM traces FINAL WHERE project_id = ${projectId} AND ${within("started_at", all)} ${live}
        GROUP BY key, is_recent`,
    );
  const tasksBy = (isNow: ChSql) =>
    chRows<Named>(
      read,
      ch`SELECT '' AS key, ${isNow} AS is_recent, toInt64(count()) AS tasks
        FROM traces FINAL WHERE project_id = ${projectId} AND ${within("started_at", all)} ${live}
        GROUP BY is_recent`,
    );
  const [errors, totals, toolTotals, models, tools, catalog] = await Promise.all([
    chRows<Count & { is_recent: number | boolean }>(
      read,
      ch`SELECT is_recent, toInt64(count()) AS runs, toInt64(countIf(failed = 0)) AS passes
        FROM (
          SELECT trace_id, min(started_at) >= ${recent.from} AS is_recent,
            countIf(status_code = 2) AS failed
          FROM spans FINAL
          WHERE project_id = ${projectId} AND span_class = 'tool' AND ${within("started_at", all)} ${live}
          GROUP BY trace_id
        ) GROUP BY is_recent`,
    ),
    tasksBy(isRecent),
    tasksBy(isSinceTool),
    using("models", isRecent),
    using("tools", isSinceTool),
    catalogChange(projectId, recent, db),
  ]);
  const on = (row: { is_recent: number | boolean }) => Boolean(Number(row.is_recent));
  const tasksOf = (rows: readonly Named[], key: string, side: boolean) =>
    Number(rows.find((row) => row.key === key && on(row) === side)?.tasks ?? 0);
  const shares = (rows: readonly Named[], totals: readonly Named[]) =>
    [...new Set(rows.map(({ key }) => key))].map((key) => ({
      key,
      recent: tally(tasksOf(totals, "", true), tasksOf(rows, key, true)),
      normal: tally(tasksOf(totals, "", false), tasksOf(rows, key, false)),
    }));
  return {
    toolErrors: {
      recent: counted(errors.find(on)),
      normal: counted(errors.find((one) => !on(one))),
    },
    models: shares(models, totals).map(({ key, ...sides }) => ({ model: key, ...sides })),
    tools: shares(tools, toolTotals).map(({ key, ...sides }) => ({ tool: key, ...sides })),
    catalog,
  };
}

/** What changed in the synced Catalog in the period, against the one before it. */
async function catalogChange(
  projectId: string,
  { from, to }: Period,
  db: HarnessDb,
): Promise<ChangeFacts["catalog"]> {
  const rows = await db
    .select({ entries: catalogFingerprints.entries, firstSeenAt: catalogFingerprints.firstSeenAt })
    .from(catalogFingerprints)
    .where(
      and(eq(catalogFingerprints.projectId, projectId), lt(catalogFingerprints.firstSeenAt, to)),
    )
    .orderBy(asc(catalogFingerprints.firstSeenAt));
  const before = rows.filter(({ firstSeenAt }) => firstSeenAt < from).at(-1);
  const after = rows.at(-1);
  if (!before || !after || after === before) return null;
  const byName = (row: typeof before) =>
    new Map(row.entries.map((entry) => [entry.name, entry.searchable]));
  const [then, now] = [byName(before), byName(after)];
  const added = [...now.keys()].filter((name) => !then.has(name));
  const removed = [...then.keys()].filter((name) => !now.has(name));
  const edited = [...now].flatMap(([name, text]) =>
    then.has(name) && then.get(name) !== text ? [name] : [],
  );
  return added.length + removed.length + edited.length > 0 ? { added, removed, edited } : null;
}

/** What the people did next, and what the readings say of the tasks. They only confirm. */
export async function confirmsIn(
  projectId: string,
  { recent, normal }: Periods,
  db: HarnessDb,
): Promise<NonNullable<DecisionNumbers["confirms"]>> {
  const { endedAt, reaction, result } = traceTurnOutcomes;
  const isRecent = sql<boolean>`${endedAt} >= ${recent.from.toISOString()}::timestamptz`;
  const rows = await db
    .select({
      isRecent,
      read: sql<number>`count(${reaction})::int`,
      corrected: sql<number>`(count(*) filter (where ${reaction} = 'corrects'))::int`,
      judged: sql<number>`count(${result})::int`,
      completed: sql<number>`(count(*) filter (where ${result} = 'completed'))::int`,
    })
    .from(traceTurnOutcomes)
    .where(
      and(
        eq(traceTurnOutcomes.projectId, projectId),
        gte(endedAt, normal.from),
        lt(endedAt, recent.to),
      ),
    )
    .groupBy(sql`1`);
  const sides = (of: (row: (typeof rows)[number]) => [number, number]): NowAndNormal => {
    const one = (isRecentSide: boolean) => {
      const row = rows.find((candidate) => candidate.isRecent === isRecentSide);
      const [runs, passed] = row ? of(row) : [0, 0];
      return tally(runs, passed);
    };
    return { recent: one(true), normal: one(false) };
  };
  return {
    // A task passes here when the person did not correct the agent.
    corrections: sides(({ read, corrected }) => [read, read - corrected]),
    completed: sides(({ judged, completed }) => [judged, completed]),
  };
}
