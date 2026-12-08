import type { AnalyzeOptions } from "@/lib/readings/trace-problems/analyze";
import { builtToWait } from "@/lib/readings/trace-signals/signals/detect-health";

/**
 * What Session issues passes its rules when `sessionIssueWaits` is on: a tool
 * that waits is one Agent health's slow-tool rule already leaves out
 * (`builtToWait`: a waiting name, a wait's shape, or a timeout cap), so the
 * two pages agree on which tools wait. A tool that delegates is read by the
 * rules themselves, from the runs.
 */
export const WAITS: NonNullable<AnalyzeOptions["waits"]> = { check: builtToWait };
