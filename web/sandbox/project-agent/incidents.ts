import { sql } from "drizzle-orm";
import type { SiteToolId } from "@/lib/console/seed/site-copilot-catalog";
import { renderSiteCopilotOtlp } from "@/lib/console/seed/site-copilot-otlp";
import { planSiteCopilot, type SiteConversation } from "@/lib/console/seed/site-copilot-plan";
import { hexOf } from "@/lib/console/seed/site-copilot-rng";
import { createSeedKey, sendSeedTraces } from "@/lib/console/seed/site-copilot-seed";
import type { SiteCall } from "@/lib/console/seed/site-copilot-turns";
import { clickHouse } from "@/lib/platform/clickhouse/client";
import {
  type ClickHouseReadiness,
  RQL_JOURNAL_TABLE,
  readinessState,
  TELEMETRY_JOURNAL,
} from "@/lib/platform/clickhouse/readiness-state";
import { withClickHouseWrites } from "@/lib/platform/clickhouse/write";
import { getDb } from "@/lib/platform/db/client";
import { withClickHouseStage } from "@/lib/synthesis/traces/clickhouse-stage";
import { recomputeTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";

/**
 * The seeded project is healthy in its last 24 hours, so the triage of a trace sweep ends with no
 * model call. It is also small: with 30 runs a day, an agent reads them one by one. An incident is more
 * runs of the same synthetic agent: healthy ones in the last two days, as in a busy project, and
 * wrong ones in the last hours. They come in through the traces route, as the seed does, and go away
 * after the case.
 */

export type Incident = {
  /** Another seed than the project's, so each run and its ids are new. */
  seed: number;
  /** The wrong runs call this tool. By default they call any tool. */
  tool?: SiteToolId;
  /** What is wrong with each call of `tool`, or with the first call of a run. */
  change?(call: SiteCall): SiteCall;
  /** How many times each call of `tool` runs. 1 by default. */
  repeat?: number;
  /** The input tokens of each model call, times this. 1 by default. */
  inputTokens?: number;
};

const HEALTHY = { seed: 100, runs: 240, hours: 48 };
const WRONG = { runs: 40, hours: 6 };
/** Turns to choose the runs from. */
const PLANNED_TURNS = 1_200;
const KEY_NAME = "eval-incident";

/** Adds the runs of an incident, and gives their trace ids. */
export async function addIncident(
  incident: Incident,
  projectId: string,
  now: Date,
): Promise<string[]> {
  const db = getDb();
  const healthy = render(HEALTHY, now);
  const wrong = render({ ...incident, ...WRONG }, now);
  const batches = [
    ...healthy.batches,
    ...wrong.batches.map((batch) => withInputTokens(batch, incident.inputTokens)),
  ];
  const traceIds = [
    ...new Set([...healthy.chatSpans, ...wrong.chatSpans].map(({ traceId }) => traceId)),
  ];
  await withClickHouseReady(async () => {
    const apiKey = await createSeedKey(projectId, db, KEY_NAME);
    try {
      for (const batch of batches) await sendSeedTraces(apiKey, batch, db);
    } finally {
      await db.execute(
        sql`delete from api_keys where project_id = ${projectId} and name = ${KEY_NAME}`,
      );
    }
    // The row of each run in `traces`. The job of the app writes it too, one minute later.
    await withClickHouseWrites(db, () =>
      db.transaction((tx) =>
        withClickHouseStage(tx, () =>
          recomputeTraceSummaries(
            tx,
            traceIds.map((traceId) => ({ projectId, traceId })),
          ),
        ),
      ),
    );
  });
  return traceIds;
}

/** Takes the runs away again, so the next case reads only the data of the seed. */
export async function removeIncident(
  projectId: string,
  traceIds: readonly string[],
): Promise<void> {
  await getDb().execute(
    sql`delete from events where project_id = ${projectId} and trace_id in ${traceIds}`,
  );
  const client = await clickHouse();
  if (!client) throw new Error("The eval has no ClickHouse.");
  const result = await client.query({
    query: `SELECT DISTINCT c.table AS name FROM system.columns c
      JOIN system.tables t ON t.database = c.database AND t.name = c.table
      WHERE c.database = currentDatabase() AND c.name = 'trace_id' AND t.engine LIKE '%MergeTree'`,
    format: "JSONEachRow",
  });
  for (const { name } of await result.json<{ name: string }>()) {
    await client.command({
      query: `DELETE FROM ${name} WHERE trace_id IN {traceIds:Array(String)}`,
      query_params: { traceIds: [...traceIds] },
    });
  }
}

type Runs = Incident & { runs: number; hours: number };

function render(runs: Runs, now: Date) {
  return renderSiteCopilotOtlp(
    { ...planSiteCopilot({ seed: runs.seed, turns: 1 }), conversations: conversationsOf(runs) },
    { anchorMs: now.getTime(), days: runs.hours / 24 },
  );
}

/** One run for each conversation, spread over the hours. */
function conversationsOf({ seed, runs, tool, change, repeat = 1 }: Runs): SiteConversation[] {
  const found = planSiteCopilot({ seed, turns: PLANNED_TURNS })
    .conversations.flatMap(({ userId, turns }) => turns.map((turn) => ({ userId, turn })))
    .filter(({ turn }) => turn.calls.every(({ outcome }) => outcome === "ok"))
    .filter(({ turn }) => (tool ? turn.calls.some((call) => call.tool === tool) : turn.calls[0]))
    .slice(0, runs);
  if (found.length < runs) throw new Error(`The plan has only ${found.length} runs: ${tool}.`);
  return found.map(({ userId, turn }, run) => {
    const wrong = (call: SiteCall, at: number) => (tool ? call.tool === tool : at === 0);
    const steps = turn.calls.flatMap((call, at) => {
      const step = { call, modelMs: turn.modelMs[at] ?? 0 };
      if (!wrong(call, at)) return [step];
      return Array.from({ length: repeat }, () => ({ ...step, call: change?.(call) ?? call }));
    });
    const calls = steps.map(({ call }) => call);
    const failed = calls.some(({ outcome }) => outcome === "error");
    return {
      key: `incident-${run}`,
      id: `conv_${hexOf(`${seed}:incident:${run}`, 24)}`,
      userId,
      position: (run + 0.5) / runs,
      turns: [
        {
          ...turn,
          index: 0,
          gapBeforeMs: 0,
          calls,
          modelMs: [...steps.map(({ modelMs }) => modelMs), turn.modelMs.at(-1) ?? 0],
          ...(failed ? { reply: "I could not look that up: the system refused the request." } : {}),
        },
      ],
    };
  });
}

function withInputTokens(batch: object, times = 1): object {
  const usage = /("key":"gen_ai\.usage\.input_tokens","value":\{"intValue":")(\d+)"/g;
  return JSON.parse(
    JSON.stringify(batch).replace(usage, (_, key, tokens) => `${key}${Number(tokens) * times}"`),
  );
}

/**
 * The app writes to ClickHouse only when each file of its migrations folders is in the journal. The
 * bundle of the image has no such folder, and the build of the image ran the migrations.
 */
async function withClickHouseReady(work: () => Promise<void>): Promise<void> {
  const state = readinessState();
  // A check that ends later would replace the state.
  await state.checking;
  const before: ClickHouseReadiness | undefined = state.readiness;
  state.readiness = {
    checkedAt: Date.now(),
    journals: [TELEMETRY_JOURNAL, RQL_JOURNAL_TABLE].map((journal) => ({ journal, missing: [] })),
  };
  try {
    await work();
  } finally {
    state.readiness = before;
  }
}
