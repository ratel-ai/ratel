import type { StatProps } from "@ratel/design-system/stat-row";
import { formatDuration, formatInteger, formatPercent } from "@/lib/synthesis/traces/v2/format";
import type { FocusCause, ProblemsFocus } from "@/lib/views/health/session-issues/page-model";
import { formatArgBytes } from "./copy";
import { formatTokens } from "./token-format";

/**
 * What fixing the few issues behind most of the waste would save, as the
 * figures Agent health shows under its Pareto: tokens (measured or estimated),
 * calls, waiting, bytes sent again and failures, each with its share of all.
 */

const hasTokens = (tokens: FocusCause["tokens"]) => tokens.input + tokens.output > 0;

export function savingStats({ saves, tokensMeasured }: ProblemsFocus): StatProps[] {
  const stats: StatProps[] = [];
  if (hasTokens(saves.tokens)) {
    stats.push(
      tokensMeasured
        ? {
            label: "Fewer tokens",
            value: formatTokens(saves.tokens),
            hint: `${formatPercent(saves.tokensOfAll)} of all tokens`,
          }
        : {
            label: "Fewer tokens, estimated",
            value: `≈ ${formatTokens(saves.tokens)}`,
            hint: `${formatPercent(saves.tokensOfAll)} of all argument tokens`,
          },
    );
  }
  if (saves.calls > 0)
    stats.push({
      label: "Fewer calls",
      value: formatInteger(saves.calls),
      hint: `${formatPercent(saves.callsOfAll)} of all calls`,
    });
  if (saves.ms > 0)
    stats.push({
      label: "Less waiting",
      value: formatDuration(saves.ms),
      hint: `${formatPercent(saves.msOfAll)} of all time in tools`,
    });
  if (saves.bytes > 0)
    stats.push({
      label: "Less sent again",
      value: formatArgBytes(saves.bytes),
      hint: `${formatPercent(saves.bytesOfAll)} of all arguments`,
    });
  if (saves.failedCalls > 0)
    stats.push({
      label: "Fewer failures",
      value: formatInteger(saves.failedCalls),
      hint: `${formatPercent(saves.failedOfAll)} of all failed calls`,
    });
  return stats;
}
