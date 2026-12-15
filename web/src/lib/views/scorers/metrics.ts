import { metricSeams } from "@/lib/synthesis/metrics/query";
import { runFunnel } from "./funnel";

/**
 * The scorers' part of the metric catalog: the funnel query, whose scorer steps read the stored
 * results from ClickHouse (`funnel.ts`). The scorer metrics themselves (pass rate, average, count)
 * read ClickHouse's `scores` in `synthesis/metrics/clickhouse.ts`. Import this module for its
 * effect wherever `runQuery` may run a funnel.
 */
metricSeams.funnel = runFunnel;
