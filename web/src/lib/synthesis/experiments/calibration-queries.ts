import type { getDb } from "@/lib/platform/db/client";
import {
  countExperimentComparisons,
  countRankingComparisons,
  getRankingComparisonSummary,
  listRankingComparisons,
} from "@/lib/synthesis/traces/experiment-calibration-queries";
import { listExperimentLifecycleArmMetrics } from "@/lib/synthesis/traces/experiment-lifecycle-queries";
import type { CalibrationQueries } from "./calibration-service";

type CalibrationQueriesDb = Pick<ReturnType<typeof getDb>, "select">;

/**
 * The calibration reads, on the ClickHouse `logs` (`ratel.experiment.*` records). `_db` is
 * unused: callers pass their Postgres handle, and none of these reads takes it.
 */
export function createCalibrationQueries(_db?: CalibrationQueriesDb): CalibrationQueries {
  return {
    countExperimentComparisons,
    getRankingComparisonSummary,
    countRankingComparisons,
    listRankingComparisons,
    listExperimentLifecycleArmMetrics,
  };
}
