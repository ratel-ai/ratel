#!/usr/bin/env tsx
/**
 * Write the missing `agent_run` rows of one project (RTL-9): the runs that were stored while
 * `toolRunInsights` was off for it. Ingest writes the row of a run only while the switch is on, and
 * without the row a run with no tool call is not in Agent health and Tasks.
 *
 * It reads the stored spans in start order and writes the rows ingest would have written, in small
 * transactions (`lib/ledger/turns/agent-run-backfill.ts`). At the end it queues a turn build.
 *
 * It is a dry run by default: it counts the runs, the rows that are there and the missing ones, and
 * writes nothing. Pass `--apply` to write. It is safe to interrupt and to run again: a run that has
 * its row gets no other one. It writes nothing while the switch is off for the project. It logs
 * counts and times only.
 *
 * Usage:
 *   DATABASE_URL=… pnpm --filter @ratel/platform backfill:agent-runs --project <id> [--apply] [--since <ISO time>] [--until <ISO time>] [--batch-size <n>] [--pause-ms <n>]
 *
 * `--since` and `--until` are limits on the start of a run. The switch is read as the app reads it:
 * give the script the environment of the app, with its RATEL_COMPOSITION and its FF_ variables.
 */

import "./load-env";
import { composition } from "@/lib/composition/ports";
import {
  type AgentRunBackfillResult,
  agentRunBackfillOptionsFromArgs,
  backfillAgentRuns,
  type RunPeriod,
} from "@/lib/ledger/turns/agent-run-backfill";
import { getDb } from "@/lib/platform/db/client";
import { toolRunInsightsOn } from "@/lib/platform/tool-run-insights-flag";

async function main() {
  const options = agentRunBackfillOptionsFromArgs(process.argv.slice(2));
  const { apply, projectId, since, until } = options;
  const enabled = await toolRunInsightsOn({ projectId });
  console.log(
    [
      apply
        ? "Writing the missing agent runs"
        : "Dry run (pass --apply to write): counting the missing agent runs",
      ` of project ${projectId}`,
      since ? `, from ${since.toISOString()}` : "",
      until ? `, before ${until.toISOString()}` : "",
      `\n  edition: ${composition.edition}, toolRunInsights: ${enabled ? "on" : "off"}`,
    ].join(""),
  );

  const startedAt = Date.now();
  const result = await backfillAgentRuns(getDb(), {
    ...options,
    onProgress: ({ spans, runs, missing, written }) =>
      console.log(`… ${spans} spans, ${runs} runs, ${missing} missing, ${written} written`),
  });
  console.log(report(result, apply));
  console.log(`  time: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
  if (!apply && !enabled)
    console.log("! --apply will stop: toolRunInsights is off for this project.");
  process.exit(result.buildsSettled ? 0 : 1);
}

function report(result: AgentRunBackfillResult, apply: boolean): string {
  const lines = [
    apply ? "✓ Agent run backfill complete" : "✓ Agent run backfill dry run: nothing was written",
    `  runs in the stored spans: ${result.runs} (of ${result.spans} spans)`,
    `  rows present: ${result.present}${period(result.presentPeriod)}`,
    `  rows missing: ${result.missing}${period(result.missingPeriod)}`,
    `  replaced by the SDK's own events, no row needed: ${result.replaced}`,
    `  in traces that were not analyzed, no row needed: ${result.notAnalyzed}`,
  ];
  if (!apply) {
    lines.push(`  rows the turn build passed, to date again: ${result.redated}`);
    return lines.join("\n");
  }
  lines.push(
    `  rows written: ${result.written}`,
    `  rows the turn build had passed, dated again: ${result.redated}`,
    `  turn build: ${result.buildQueued ? "queued" : "not needed"}`,
  );
  if (result.writtenPeriod)
    lines.push(
      `  received_at of the written rows: ${result.writtenPeriod.first} to ${result.writtenPeriod.last}`,
    );
  if (!result.buildsSettled)
    lines.push("✗ A turn build did not end in time. Run the same command again to check its rows.");
  return lines.join("\n");
}

function period(value: RunPeriod | null): string {
  return value ? `, started ${value.first.toISOString()} to ${value.last.toISOString()}` : "";
}

main().catch((err) => {
  console.error(`✗ Agent run backfill failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
