import { median } from "./baselines";
import { fingerprintError } from "./fingerprint";
import type { ProblemMetric, ToolCall } from "./types";

/**
 * What the traces can say about why a window issue happens, read from the
 * calls themselves, so the fix names what to change and not only where to
 * look: whether the failed calls were turned down before any work (their
 * arguments), whether the call that worked sent the same arguments (it needed
 * a step first) or different ones (the agent learned what to send), which
 * message or which harness a rise comes from. Each fact is set only when the
 * traces hold it; the fix says plainly what they don't. Pure.
 */

/** The MCP server a tool comes from, by the `mcp__<server>__<tool>` name harnesses give MCP tools; null for any other name. */
export function serverOf(toolId: string): string | null {
  const match = /^mcp__(.+?)__./.exec(toolId);
  return match ? match[1]! : null;
}

/** The other tools of a detour that come from the failing tool's own server. */
export function siblingsOf(toolId: string, detour: readonly string[]): string[] {
  const server = serverOf(toolId);
  return server ? detour.filter((other) => serverOf(other) === server) : [];
}

const share = (part: number, whole: number): number | null =>
  whole > 0 ? Math.round((part / whole) * 10_000) / 10_000 : null;
const sizes = (calls: readonly ToolCall[]): number[] =>
  calls.flatMap((call) => (call.argsBytes === null ? [] : [call.argsBytes]));

/**
 * Failed calls turned down within `fastRejectMs`: before the tool did any work,
 * so on their arguments. Callers pass the tool's own bound (`rejectedWithinMs`):
 * a failure far faster than the tool's successful calls.
 */
export function fastRejectShare(failed: readonly ToolCall[], fastRejectMs: number): number | null {
  const timed = failed.filter((call) => call.tookMs !== null);
  return share(timed.filter((call) => call.tookMs! <= fastRejectMs).length, timed.length);
}

/** The most common message of failed calls that say why, with its share of them; null when none says. */
export function topMessage(
  failed: readonly ToolCall[],
): { template: string; key: string; share: number } | null {
  const counts = new Map<string, { template: string; count: number }>();
  for (const call of failed) {
    const error = fingerprintError(call.error);
    if (error.noDetail) continue;
    const entry = counts.get(error.key) ?? { template: error.template, count: 0 };
    counts.set(error.key, entry);
    entry.count += 1;
  }
  let best: { key: string; template: string; count: number } | null = null;
  for (const [key, entry] of counts)
    if (!best || entry.count > best.count) best = { key, ...entry };
  return best
    ? { template: best.template, key: best.key, share: share(best.count, failed.length) ?? 0 }
    : null;
}

/** A failed call and the call of the same tool that worked after the detour. */
export interface RecoveredPair {
  failed: ToolCall;
  worked: ToolCall;
}

/** What a detour's failures and the calls that then worked say. */
export function recoveryDiagnosis(
  toolId: string,
  detour: readonly string[],
  pairs: readonly RecoveredPair[],
  fastRejectMs: number,
): Record<string, ProblemMetric> {
  const hashed = pairs.filter((pair) => pair.failed.argsExact && pair.worked.argsExact);
  const sized = pairs.filter(
    (pair) => pair.failed.argsBytes !== null && pair.worked.argsBytes !== null,
  );
  const out: Record<string, ProblemMetric> = { siblings: siblingsOf(toolId, detour).join(", ") };
  const rejected = fastRejectShare(
    pairs.map((pair) => pair.failed),
    fastRejectMs,
  );
  if (rejected !== null) out.fastRejectShare = rejected;
  // The same arguments worked after the detour: they were right, the call needed something done first.
  if (hashed.length > 0)
    out.sameArgsShare = share(
      hashed.filter((pair) => pair.failed.argsKey === pair.worked.argsKey).length,
      hashed.length,
    );
  if (sized.length > 0) {
    out.failedBytes = median(sized.map((pair) => pair.failed.argsBytes!));
    out.workedBytes = median(sized.map((pair) => pair.worked.argsBytes!));
    out.changedSizeShare = share(
      sized.filter((pair) => pair.failed.argsBytes !== pair.worked.argsBytes).length,
      sized.length,
    );
  }
  const message = topMessage(pairs.map((pair) => pair.failed));
  if (message) out.message = message.template;
  return out;
}

/** What one segment's failures say against the same tool's calls in the others. */
export function segmentDiagnosis(
  segmentFailed: readonly ToolCall[],
  otherFailed: readonly ToolCall[],
  otherOk: readonly ToolCall[],
  fastRejectMs: number,
): Record<string, ProblemMetric> {
  const out: Record<string, ProblemMetric> = {};
  const rejected = fastRejectShare(segmentFailed, fastRejectMs);
  if (rejected !== null) out.fastRejectShare = rejected;
  const otherRejected = fastRejectShare(otherFailed, fastRejectMs);
  if (otherRejected !== null) out.otherFastRejectShare = otherRejected;
  const failedSizes = sizes(segmentFailed);
  const okSizes = sizes(otherOk);
  if (failedSizes.length > 0 && okSizes.length > 0) {
    out.failedBytes = median(failedSizes);
    out.otherOkBytes = median(okSizes);
  }
  const message = topMessage(segmentFailed);
  if (message) {
    out.message = message.template;
    out.messageShare = message.share;
    // How often the others fail with the same message: near none, it is this harness's own.
    out.otherMessageShare =
      share(
        otherFailed.filter((call) => fingerprintError(call.error).key === message.key).length,
        otherFailed.length,
      ) ?? 0;
  }
  return out;
}

/** The segment with the largest share of some calls, and that share. */
function topSegment(calls: readonly ToolCall[]): { segment: string; share: number } | null {
  const counts = new Map<string, number>();
  for (const call of calls)
    if (call.segment) counts.set(call.segment, (counts.get(call.segment) ?? 0) + 1);
  let best: { segment: string; count: number } | null = null;
  for (const [segment, count] of counts) if (!best || count > best.count) best = { segment, count };
  return best ? { segment: best.segment, share: share(best.count, calls.length) ?? 0 } : null;
}

const segmentShare = (calls: readonly ToolCall[], segment: string): number =>
  share(calls.filter((call) => call.segment === segment).length, calls.length) ?? 0;

/** What a rise in failures from one day on says: a new message, one harness behind it, a change in the arguments. */
export function failureChangeDiagnosis(
  before: readonly ToolCall[],
  after: readonly ToolCall[],
  fastRejectMs: number,
): Record<string, ProblemMetric> {
  const failedBefore = before.filter((call) => call.outcome === "error");
  const failedAfter = after.filter((call) => call.outcome === "error");
  const out: Record<string, ProblemMetric> = {};
  const message = topMessage(failedAfter);
  if (message) {
    out.message = message.template;
    out.messageShare = message.share;
    out.messageBefore = failedBefore.filter(
      (call) => fingerprintError(call.error).key === message.key,
    ).length;
  }
  // One harness or agent behind the rise: most of the failures since, far more than its part of the calls before.
  const driver = topSegment(failedAfter);
  if (driver) {
    out.driverSegment = driver.segment;
    out.driverShareOfFailures = driver.share;
    out.driverShareBefore = segmentShare(before, driver.segment);
  }
  const rejected = fastRejectShare(failedAfter, fastRejectMs);
  if (rejected !== null) out.fastRejectShare = rejected;
  const sizesBefore = sizes(before);
  const sizesAfter = sizes(after);
  if (sizesBefore.length > 0 && sizesAfter.length > 0) {
    out.bytesBefore = median(sizesBefore);
    out.bytesAfter = median(sizesAfter);
  }
  return out;
}

/** What a rise in waiting from one day on says: another mix of harnesses, or larger arguments, or neither. */
export function latencyChangeDiagnosis(
  before: readonly ToolCall[],
  after: readonly ToolCall[],
): Record<string, ProblemMetric> {
  const out: Record<string, ProblemMetric> = {};
  const driver = topSegment(after);
  if (driver) {
    out.driverSegment = driver.segment;
    out.driverShareAfter = driver.share;
    out.driverShareBefore = segmentShare(before, driver.segment);
  }
  const sizesBefore = sizes(before);
  const sizesAfter = sizes(after);
  if (sizesBefore.length > 0 && sizesAfter.length > 0) {
    out.bytesBefore = median(sizesBefore);
    out.bytesAfter = median(sizesAfter);
  }
  return out;
}
