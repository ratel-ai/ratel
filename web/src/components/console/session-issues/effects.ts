import { ERROR_CLASS_LABELS, problemLabel } from "@/lib/readings/trace-problems/copy";
import { formatDuration, formatInteger } from "@/lib/synthesis/traces/v2/format";
import type { IssueRow, IssueWaste } from "@/lib/views/health/session-issues/page-model";
import { formatArgBytes, plural } from "./copy";
import { formatTokens } from "./token-format";

/**
 * What an issue causes, in a few parts: the tokens, failed or extra calls,
 * waiting and bytes it wastes, counted once each as the Pareto counts them.
 * Short by default, for a table cell ("≈ 11.1K tokens · +531 calls · 1m 28s
 * wait"); in full words for the cell's title ("531 extra calls", "1 min 28 s
 * of waiting"). The same facts either way, so a cause reads the same
 * everywhere. Pure.
 */

const WAITING_FROM_MS = 1_000;

/** A duration in a few characters: "450ms", "12s", "1m 28s", "34m", "1h 5m". */
export function shortDuration(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  const seconds = Math.round(ms / 1_000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60)
    return seconds % 60 === 0 || minutes >= 10 ? `${minutes}m` : `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
}

/** The parts of a waste, largest kind first; tokens are "≈" when estimated from arguments. */
export function wasteEffects(waste: IssueWaste, tokensMeasured: boolean, full = false): string[] {
  const parts: string[] = [];
  if (waste.tokens.input + waste.tokens.output > 0)
    parts.push(`${tokensMeasured ? "" : "≈ "}${formatTokens(waste.tokens)} tokens`);
  if (waste.failedCalls > 0)
    parts.push(
      full
        ? plural(waste.failedCalls, "failed call")
        : `${formatInteger(waste.failedCalls)} failed`,
    );
  else if (waste.wastedCalls > 0)
    parts.push(
      full ? plural(waste.wastedCalls, "extra call") : `+${formatInteger(waste.wastedCalls)} calls`,
    );
  if (waste.wastedMs >= WAITING_FROM_MS)
    parts.push(
      full
        ? `${formatDuration(waste.wastedMs)} of waiting`
        : `${shortDuration(waste.wastedMs)} wait`,
    );
  if (waste.wastedBytes > 0)
    parts.push(
      full
        ? `${formatArgBytes(waste.wastedBytes)} sent again`
        : `${formatArgBytes(waste.wastedBytes)} resent`,
    );
  return parts;
}

/** What an issue causes: its waste, or for one counted elsewhere what it did. Short for a cell; `full` in plain words. */
export function issueEffects(
  row: Pick<IssueRow, "kind" | "calls" | "metrics" | "waste">,
  tokensMeasured: boolean,
  full = false,
): string[] {
  if (row.waste) return wasteEffects(row.waste, tokensMeasured, full);
  switch (row.kind) {
    case "error_burst":
      return [
        full
          ? `${plural(row.calls, "failed call")} at once`
          : `${formatInteger(row.calls)} failed at once`,
      ];
    case "retry_while_failing":
      return [
        full
          ? `${plural(row.calls, "failed call")} in a row`
          : `${formatInteger(row.calls)} failed in a row`,
      ];
    case "guessed_tool":
      return [
        full
          ? `${plural(row.calls, "call")} to a name that does not exist`
          : `${formatInteger(row.calls)} calls, unknown name`,
      ];
    case "ended_on_failure":
      return [
        full
          ? `${plural(row.calls, "session")} stopped at this failure`
          : `${formatInteger(row.calls)} sessions stopped`,
      ];
    default:
      return [];
  }
}

/** Why an issue has no share of the waste, for the empty cell's title. */
export function noShareReason(kind: IssueRow["kind"]): string {
  return kind === "error_burst" || kind === "retry_while_failing" || kind === "ended_on_failure"
    ? "Its failed calls are counted under its error."
    : "None of its calls went to waste.";
}

/** An issue in a few words, one line: what kind, and for an error what it said. The tools are in its Panel. */
export function issueTitle(
  row: Pick<IssueRow, "kind" | "error"> & Partial<Pick<IssueRow, "metrics">>,
): string {
  if (!row.error) return problemLabel(row);
  return `${problemLabel(row)}: ${row.error.template || ERROR_CLASS_LABELS[row.error.errorClass]}`;
}

/** A tool's own name without its MCP server: `task_update` for `mcp__board__task_update`. */
export function shortToolName(toolId: string): string {
  const match = /^mcp__.+?__(.+)$/.exec(toolId);
  return match ? match[1]! : toolId;
}
