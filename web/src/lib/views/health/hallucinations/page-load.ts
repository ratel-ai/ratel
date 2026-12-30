import { getDb } from "@/lib/platform/db/client";
import type { WindowDays } from "@/lib/readings/trace-signals/view";
import {
  buildHallucinationsPage,
  type HallucinationsPageModel,
  uncheckedReason,
} from "@/lib/views/health/hallucinations/page-model";
import {
  countWindowTurns,
  loadCoverage,
  loadLastRead,
  loadPageFindings,
  loadReplyShare,
  type PageDb,
} from "@/lib/views/health/hallucinations/page-queries";
import type { HallucinationsQuery } from "@/lib/views/health/hallucinations/paths";
import { loadToolNames, toolNameCheck } from "@/lib/views/health/hallucinations/tool-names";

const DAY_MS = 86_400_000;

export interface LoadHallucinationsPageOptions {
  projectId: string;
  windowDays: WindowDays;
  query: HallucinationsQuery;
  now?: Date;
  db?: PageDb;
}

/** The Hallucinations page for one project and window, from the stored findings. */
export async function loadHallucinationsPage(
  options: LoadHallucinationsPageOptions,
): Promise<HallucinationsPageModel> {
  const now = options.now ?? new Date();
  const db = options.db ?? getDb();
  const window = { from: new Date(now.getTime() - options.windowDays * DAY_MS), to: now };
  const [found, turns, lastRead, coverage] = await Promise.all([
    loadPageFindings(options.projectId, window, db),
    countWindowTurns(options.projectId, window, db),
    loadLastRead(options.projectId, db),
    loadCoverage(options.projectId, window, db),
  ]);
  const none = found.findings.length === 0 && turns > 0;
  // Tools the rules have nothing to read for are checked by name instead.
  const byName = none && uncheckedReason("tool", coverage) !== null;
  const [names, replyShare] = await Promise.all([
    byName ? loadToolNames(options.projectId, window, db) : [],
    none ? loadReplyShare(options.projectId, window, db).catch(() => null) : null,
  ]);
  return buildHallucinationsPage(
    {
      projectId: options.projectId,
      windowDays: options.windowDays,
      findings: found.findings,
      turns,
      lastReadAt: lastRead.at,
      partialAt: lastRead.partialAt,
      capped: found.capped,
      coverage,
      aliases: lastRead.aliases,
      toolNames: byName ? toolNameCheck(names) : null,
      replyShare,
    },
    options.query,
  );
}
