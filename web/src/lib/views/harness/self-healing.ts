import { getLogger } from "@/lib/platform/logger";
import { type HistoryItem, historyOf, type RoundEnd, statusOf, type Tone } from "./history";
import { verdictOf, waitingRuns } from "./home-model";
import { loadResults } from "./improved";
import { listLiveTexts } from "./live-texts";
import { type HarnessDb, listHarnessRuns } from "./queries";
import { approvedRules } from "./rules";
import { partOfRun } from "./run-part";
import type { HarnessLiveTextRow } from "./schema";
import { loadSettings, type SettingsDeps, type SettingsView } from "./settings";
import { CHART_DAYS, CHART_MIN_TASKS } from "./thresholds";
import type { CandidateKind } from "./types";
import { isUntested } from "./untested";
import { listDecisions } from "./watch";
import { type FactsDeps, qualityByDay } from "./watch-facts";

/** The self-healing of a project on the Harness page: its switch, live quality, and what Ratel did. */

const DAY_MS = 86_400_000;
const HISTORY_DAYS = 90;
const NEWEST_RUNS = 100;

export type QualityPoint = { day: string; tasks: number; rate: number };
export type QualityMark = { at: string; label: string };
export type QualityChart = {
  /** The first and the last day of the chart. */
  from: string;
  to: string;
  points: QualityPoint[];
  /** Each time that a new version went live. */
  marks: QualityMark[];
};

export type SelfHealing = {
  settings: SettingsView;
  status: Record<CandidateKind, { tone: Tone; text: string }>;
  /** Null: the scores could not be read. */
  chart: QualityChart | null;
  history: HistoryItem[];
};

export type SelfHealingDeps = Omit<SettingsDeps, "enabled"> & FactsDeps;

export async function loadSelfHealing(
  projectId: string,
  deps: SelfHealingDeps,
): Promise<SelfHealing> {
  const { db } = deps;
  const now = deps.now();
  const since = new Date(now.getTime() - HISTORY_DAYS * DAY_MS);
  const [settings, results, lives, [latest], history] = await Promise.all([
    loadSettings(projectId, deps),
    loadResults(projectId, NEWEST_RUNS, db),
    listLiveTexts(projectId, since, db),
    listDecisions(projectId, 1, db),
    readHistory(projectId, db, now),
  ]);
  const waiting = waitingRuns(results);
  const [live] = lives
    .filter(({ endedAt }) => !endedAt)
    .toSorted((a, b) => b.liveAt.getTime() - a.liveAt.getTime());
  const statusOfPart = (part: CandidateKind) =>
    statusOf({
      part,
      isOn: settings.parts[part],
      latest: latest ?? null,
      isWorse: lives.some(
        ({ kind, endedAt, verdict }) => kind === part && !endedAt && verdict === "worse",
      ),
      waits: waiting.has(part),
      round: latest?.runId ? history.rounds.get(latest.runId) : undefined,
      live,
      lowRules: settings.ruleWarning.low?.rules.length ?? 0,
    });
  return {
    settings,
    status: { prompt: statusOfPart("prompt"), playbook: statusOfPart("playbook") },
    chart: await chartOf(projectId, lives, now, deps),
    history: history.items,
  };
}

async function chartOf(
  projectId: string,
  lives: readonly HarnessLiveTextRow[],
  now: Date,
  deps: SelfHealingDeps,
): Promise<QualityChart | null> {
  const from = new Date(now.getTime() - (CHART_DAYS - 1) * DAY_MS);
  from.setUTCHours(0, 0, 0, 0);
  try {
    const rules = (await approvedRules(projectId, deps.db)).map(({ scorer }) => scorer);
    const days = await qualityByDay(projectId, rules, { from, to: now }, deps);
    return {
      from: from.toISOString().slice(0, 10),
      to: now.toISOString().slice(0, 10),
      points: days
        .filter(({ tasks }) => tasks >= CHART_MIN_TASKS)
        .map(({ day, tasks, passed }) => ({ day, tasks, rate: passed / tasks })),
      marks: lives
        .filter(({ liveAt }) => liveAt >= from)
        .map(({ kind, version, how, liveAt }) => ({
          at: liveAt.toISOString(),
          // A copied prompt has no version of its own in the Catalog.
          label:
            kind === "playbook"
              ? `Playbook ${version}`
              : how === "shipped"
                ? `Prompt ${version}`
                : "New prompt",
        }))
        .toReversed(),
    };
  } catch (err) {
    getLogger("harness").error({ err, project_id: projectId }, "harness_quality_not_read");
    return null;
  }
}

/** What Ratel saw and did in the last 90 days, the newest first. */
export async function loadHistory(
  projectId: string,
  db: HarnessDb,
  now = new Date(),
): Promise<HistoryItem[]> {
  return (await readHistory(projectId, db, now)).items;
}

async function readHistory(
  projectId: string,
  db: HarnessDb,
  now: Date,
): Promise<{ items: HistoryItem[]; rounds: Map<string, RoundEnd> }> {
  const since = new Date(now.getTime() - HISTORY_DAYS * DAY_MS);
  const [decisions, runs, results, lives] = await Promise.all([
    listDecisions(projectId, HISTORY_DAYS, db),
    listHarnessRuns(projectId, NEWEST_RUNS, db),
    loadResults(projectId, NEWEST_RUNS, db),
    listLiveTexts(projectId, since, db),
  ]);
  const waiting = new Set(waitingRuns(results).values());
  const rounds = new Map(
    runs.map((run): [string, RoundEnd] => {
      const part = partOfRun(run);
      const result = results.find((one) => one.run.id === run.id);
      const isBetter =
        part !== null &&
        result !== undefined &&
        run.outcomeCode !== "unreliable" &&
        verdictOf(result.arms, part) === "better";
      const rateOf = (arm: string) => result?.arms.find((one) => one.arm === arm)?.passRate ?? null;
      const status = run.status === "completed" ? "completed" : run.finishedAt ? "stopped" : "open";
      return [
        run.id,
        {
          status,
          better: isBetter ? { before: rateOf("baseline"), after: rateOf(part) } : null,
          waits: waiting.has(run.id),
          isUntested: isUntested(run),
          message: run.outcomeMessage,
        },
      ];
    }),
  );
  const recent = decisions.filter(({ decidedAt }) => decidedAt >= since);
  return { items: historyOf({ decisions: recent, rounds, lives }), rounds };
}
