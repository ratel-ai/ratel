import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { ExperimentWindow } from "@/lib/synthesis/experiments/service";
import type {
  ExperimentArmConversionMetrics,
  ExperimentConversionMetrics,
  ExperimentLifecycleArmMetrics,
  ExperimentLifecycleDiagnostics,
} from "@/lib/synthesis/experiments/types";
import * as fromClickHouse from "./clickhouse/experiment-queries";

const ARM_EVENT_NAMES = [
  "ratel.experiment.results",
  "ratel.experiment.comparison",
  "ratel.experiment.skip",
  "ratel.experiment.fallback",
  "ratel.experiment.drop",
] as const;
const SKIP_EVENT = "ratel.experiment.skip";
const FALLBACK_EVENT = "ratel.experiment.fallback";
const DROP_EVENT = "ratel.experiment.drop";
const RESULTS_EVENT = "ratel.experiment.results";
const INVOCATION_EVENT = "ratel.experiment.invocation";
const OUTCOME_EVENT = "ratel.experiment.outcome";
const TOP1_KEY = "ratel.experiment.agreement.top1";
const EXACT_ORDER_KEY = "ratel.experiment.agreement.exact_order";
const JACCARD_KEY = "ratel.experiment.agreement.jaccard_at_k";
const AGREEMENT_K_KEY = "ratel.experiment.agreement.k";
const DROP_REASON_KEY = "ratel.experiment.drop.reason";
const FALLBACK_EFFECTIVE_ARM_KEY = "ratel.experiment.fallback.effective_arm";
const INVOCATION_ATTRIBUTED_KEY = "ratel.experiment.invocation.attributed";
const EFFECTIVE_ARM_KEY = "ratel.experiment.effective_arm";
const INVOCATION_RANK_KEY = "ratel.experiment.invocation.rank";
const INVOCATION_AGE_MS_KEY = "ratel.experiment.invocation.age_ms";
const OUTCOME_LABEL_KEY = "ratel.experiment.outcome.label";
const OUTCOME_SCORE_KEY = "ratel.experiment.outcome.score";

/**
 * The experiment lifecycle reads (`ratel.experiment.*` log records), on ClickHouse `logs`
 * (`clickhouse/experiment-queries.ts`).
 */

/** Aggregate rank agreement and reliability funnel metrics per shadow arm. */
export async function listExperimentLifecycleArmMetrics(
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
): Promise<ExperimentLifecycleArmMetrics[]> {
  const clickHouse = await telemetryReadClient();
  const [rows, dropReasons] = await Promise.all([
    fromClickHouse.lifecycleArmRows(
      clickHouse,
      projectId,
      experimentName,
      window,
      {
        top1: TOP1_KEY,
        exactOrder: EXACT_ORDER_KEY,
        jaccard: JACCARD_KEY,
        agreementK: AGREEMENT_K_KEY,
      },
      { arm: ARM_EVENT_NAMES, skip: SKIP_EVENT, fallback: FALLBACK_EVENT, drop: DROP_EVENT },
    ),
    fromClickHouse.dropReasonRows(
      clickHouse,
      projectId,
      experimentName,
      window,
      DROP_EVENT,
      DROP_REASON_KEY,
    ),
  ]);
  const reasonsByArm = new Map<string, Record<string, number>>();
  for (const row of dropReasons) {
    const reasons = reasonsByArm.get(row.arm) ?? {};
    reasons[row.reason] = row.count;
    reasonsByArm.set(row.arm, reasons);
  }

  return rows.map((row) => {
    const denominator = row.comparisonCount + row.dropCount + row.skipCount;
    return {
      arm: row.arm,
      role: "shadow",
      comparisonCount: row.comparisonCount,
      top1Rate: row.top1Rate,
      exactOrderRate: row.exactOrderRate,
      averageJaccardAtK: row.averageJaccardAtK,
      agreementK: row.agreementK,
      skipCount: row.skipCount,
      fallbackCount: row.fallbackCount,
      dropCount: row.dropCount,
      dropsByReason: reasonsByArm.get(row.arm) ?? {},
      shadowCoverage: denominator === 0 ? null : row.comparisonCount / denominator,
    };
  });
}

/** Aggregate delayed outcomes and later invocations by the arm that served. */
export async function getExperimentConversionMetrics(
  projectId: string,
  experimentName: string,
  window: ExperimentWindow,
): Promise<ExperimentConversionMetrics> {
  const clickHouse = await telemetryReadClient();
  const {
    outcomes,
    labels,
    invocations,
    ranks,
    totals: invocationTotals,
  } = await fromClickHouse.conversionRows(clickHouse, projectId, experimentName, window, {
    results: RESULTS_EVENT,
    fallback: FALLBACK_EVENT,
    outcome: OUTCOME_EVENT,
    invocation: INVOCATION_EVENT,
    fallbackEffectiveArm: FALLBACK_EFFECTIVE_ARM_KEY,
    outcomeLabel: OUTCOME_LABEL_KEY,
    outcomeScore: OUTCOME_SCORE_KEY,
    invocationAttributed: INVOCATION_ATTRIBUTED_KEY,
    effectiveArm: EFFECTIVE_ARM_KEY,
    invocationRank: INVOCATION_RANK_KEY,
    invocationAgeMs: INVOCATION_AGE_MS_KEY,
  });
  const outcomesByArm = new Map<string, ExperimentArmConversionMetrics>();
  for (const row of outcomes) {
    if (row.arm === null) continue;
    outcomesByArm.set(
      row.arm,
      emptyConversionArm(row.arm, {
        outcomeCount: row.outcomeCount,
        unlabeledOutcomeCount: row.unlabeledOutcomeCount,
        averageOutcomeScore: row.averageOutcomeScore,
      }),
    );
  }
  for (const row of labels) {
    if (row.arm === null || row.label === null) continue;
    const arm = outcomesByArm.get(row.arm) ?? emptyConversionArm(row.arm);
    arm.outcomesByLabel[row.label] = row.count;
    outcomesByArm.set(row.arm, arm);
  }
  for (const row of invocations) {
    if (row.arm === null) continue;
    const arm = outcomesByArm.get(row.arm) ?? emptyConversionArm(row.arm);
    arm.invocationCount = row.invocationCount;
    arm.servedInvocationCount = row.servedInvocationCount;
    arm.notServedInvocationCount = row.notServedInvocationCount;
    arm.averageInvocationAgeMs = row.averageInvocationAgeMs;
    outcomesByArm.set(row.arm, arm);
  }
  for (const row of ranks) {
    if (row.arm === null || row.rank === null) continue;
    const arm = outcomesByArm.get(row.arm) ?? emptyConversionArm(row.arm);
    arm.invocationRankHistogram[String(row.rank)] = row.count;
    outcomesByArm.set(row.arm, arm);
  }

  const invocationCount = invocationTotals?.invocationCount ?? 0;
  const attributedInvocationCount = invocationTotals?.attributedInvocationCount ?? 0;
  return {
    arms: [...outcomesByArm.values()].sort((left, right) => compareStrings(left.arm, right.arm)),
    invocationCount,
    attributedInvocationCount,
    unattributedInvocationCount: invocationCount - attributedInvocationCount,
    invocationAttributionRate:
      invocationCount === 0 ? null : attributedInvocationCount / invocationCount,
    unresolvedOutcomeCount: outcomes.find((row) => row.arm === null)?.outcomeCount ?? 0,
  };
}

/** Probe whether arm-anchored lifecycle events reached this project and window. */
export async function getExperimentLifecycleDiagnostics(
  projectId: string,
  window: ExperimentWindow,
): Promise<ExperimentLifecycleDiagnostics> {
  return fromClickHouse.lifecycleDiagnostics(
    await telemetryReadClient(),
    projectId,
    window,
    ARM_EVENT_NAMES,
  );
}

function emptyConversionArm(
  arm: string,
  overrides: Partial<ExperimentArmConversionMetrics> = {},
): ExperimentArmConversionMetrics {
  return {
    arm,
    outcomeCount: 0,
    outcomesByLabel: {},
    unlabeledOutcomeCount: 0,
    averageOutcomeScore: null,
    invocationCount: 0,
    servedInvocationCount: 0,
    notServedInvocationCount: 0,
    invocationRankHistogram: {},
    averageInvocationAgeMs: null,
    ...overrides,
  };
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
