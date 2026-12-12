import { fingerprintError } from "./fingerprint";
import { errorHint } from "./hints";
import { DEFAULT_PROBLEM_THRESHOLDS, type ProblemThresholds } from "./thresholds";
import { costBetween, sumUsd, tokensBetween } from "./timeline";
import {
  type ErrorFingerprint,
  type ErrorGroup,
  type ErrorIncident,
  MAX_EXAMPLES,
  MAX_SAMPLE_CHARS,
  type ProblemExample,
  type SessionTimeline,
} from "./types";

/**
 * Errors added up: one group per tool and normalized message, with how often
 * the agent got past it, and the bursts where it hit several sessions at
 * once. A burst is what an outage looks like from the outside, and it is the
 * one thing a per-session reading can never show.
 */

/** One failed call of a group. */
export interface ErrorHit {
  at: number;
  sessionId: string;
  eventId: string;
  tookMs: number;
  /** The model round trip that read the failure; null when the session sent no priced model call. */
  costUsd: number | null;
  tokens: number;
  message: string;
  /** The same tool succeeded within the next few calls of the session. */
  recovered: boolean;
  /** It was the session's last call. */
  endedSession: boolean;
  /** Not recovered, and the same tool was called again within the next few calls. */
  failedAgain: boolean;
  /** Came back within the fast-reject time, so nothing ran before the arguments were turned down. */
  fastRejected: boolean;
  /** What the failed call's arguments weighed; null when the call did not say. */
  argsBytes: number | null;
}

/** The middle value, or null when there is none. */
function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

interface GroupDraft {
  toolId: string;
  error: ErrorFingerprint;
  hits: ErrorHit[];
}

const HOUR_MS = 3_600_000;

/** What errors are added up by: the tool and the fingerprint of its message. An error group's id. */
export const errorGroupId = (toolId: string, error: ErrorFingerprint): string =>
  `${toolId}|${error.key}`;

/** The newest hit of each of the newest sessions, with how many hits the session has. */
function examplesOf(
  hits: readonly Pick<ErrorHit, "at" | "sessionId" | "eventId">[],
): ProblemExample[] {
  const perSession = new Map<string, number>();
  for (const hit of hits) perSession.set(hit.sessionId, (perSession.get(hit.sessionId) ?? 0) + 1);
  const examples: ProblemExample[] = [];
  const shown = new Set<string>();
  for (let i = hits.length - 1; i >= 0 && examples.length < MAX_EXAMPLES; i -= 1) {
    const hit = hits[i]!;
    if (shown.has(hit.sessionId)) continue;
    shown.add(hit.sessionId);
    examples.push({
      sessionId: hit.sessionId,
      eventId: hit.eventId,
      at: hit.at,
      calls: perSession.get(hit.sessionId)!,
    });
  }
  return examples;
}

/**
 * The bursts among one error's hits (oldest first): runs of hits no further
 * apart than the window, in enough sessions, and far denser than the error's
 * own average rate over `spanMs`, so an error that simply happens all day is
 * not a burst and one session retrying is not one either. Newest first.
 * `total` is the error's count over `spanMs` when the hits given are only the
 * newest part of it (Overview reads a day of hits against a longer baseline).
 */
export function findIncidents(
  hits: readonly (Pick<ErrorHit, "at" | "sessionId" | "eventId" | "tookMs" | "costUsd"> & {
    tokens?: number;
  })[],
  spanMs: number,
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
  total: number = hits.length,
): ErrorIncident[] {
  const out: ErrorIncident[] = [];
  let i = 0;
  while (i < hits.length) {
    let j = i;
    while (j + 1 < hits.length && hits[j + 1]!.at - hits[j]!.at <= t.burstWindowMs) j += 1;
    const run = hits.slice(i, j + 1);
    const startAt = run[0]!.at;
    const endAt = run[run.length - 1]!.at;
    const sessionIds = [...new Set(run.map((hit) => hit.sessionId))];
    // What the error's average rate would have put in a stretch this long.
    const expected =
      (Math.max(total, hits.length) * Math.max(endAt - startAt, t.burstWindowMs)) /
      Math.max(spanMs, HOUR_MS);
    if (
      run.length >= t.burstMinErrors &&
      sessionIds.length >= t.burstMinSessions &&
      run.length >= t.burstRateMultiple * expected
    ) {
      out.push({
        startAt,
        endAt,
        errors: run.length,
        sessions: sessionIds.length,
        sessionIds,
        toolMs: run.reduce((total, hit) => total + hit.tookMs, 0),
        costUsd: sumUsd(run.map((hit) => hit.costUsd)),
        tokens: run.reduce((total, hit) => total + (hit.tokens ?? 0), 0),
        examples: examplesOf(run),
      });
    }
    i = j + 1;
  }
  return out.reverse();
}

/**
 * Every error of every session, grouped by tool and fingerprint, largest group
 * first. `spanMs` is the window the timelines were read over (see
 * `timelineSpanMs` when there is none): a burst is measured against it.
 */
export function groupErrors(
  timelines: readonly SessionTimeline[],
  spanMs: number,
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
): ErrorGroup[] {
  const drafts = new Map<string, GroupDraft>();
  for (const timeline of timelines) {
    const { sessionId, calls } = timeline;
    calls.forEach((call, index) => {
      if (call.outcome !== "error") return;
      const error = fingerprintError(call.error);
      const id = errorGroupId(call.toolId, error);
      let draft = drafts.get(id);
      if (!draft) {
        draft = { toolId: call.toolId, error, hits: [] };
        drafts.set(id, draft);
      }
      const ahead = calls.slice(index + 1, index + 1 + t.recoveryLookahead);
      const recovered = ahead.some(
        (later) => later.toolId === call.toolId && later.outcome === "ok",
      );
      draft.hits.push({
        at: call.at,
        sessionId,
        eventId: call.eventId,
        tookMs: call.tookMs ?? 0,
        costUsd: costBetween(timeline, call.at, call.at),
        tokens: tokensBetween(timeline, call.at, call.at, call.argsBytes ?? 0),
        message: call.error ?? "",
        recovered,
        endedSession: index === calls.length - 1,
        failedAgain: !recovered && ahead.some((later) => later.toolId === call.toolId),
        fastRejected: call.tookMs !== null && call.tookMs <= t.fastRejectMs,
        argsBytes: call.argsBytes,
      });
    });
  }

  // What the calls of each tool that worked usually carry: what a failed call's arguments are set against.
  const worked = new Map<string, number[]>();
  for (const { calls } of timelines) {
    for (const call of calls) {
      if (call.outcome !== "ok" || call.argsBytes === null) continue;
      const sizes = worked.get(call.toolId) ?? [];
      sizes.push(call.argsBytes);
      worked.set(call.toolId, sizes);
    }
  }

  const groups = [...drafts].map(([id, draft]): ErrorGroup => {
    const hits = [...draft.hits].sort((a, b) => a.at - b.at || (a.eventId < b.eventId ? -1 : 1));
    const newest = hits[hits.length - 1]!;
    const sessionIds = [...new Set(hits.map((hit) => hit.sessionId))];
    const hint = errorHint(newest.message);
    return {
      id,
      toolId: draft.toolId,
      error: draft.error,
      sample: newest.message.slice(0, MAX_SAMPLE_CHARS),
      ...(hint ? { hint } : {}),
      count: hits.length,
      sessions: sessionIds.length,
      sessionIds,
      recovered: hits.filter((hit) => hit.recovered).length,
      endedSession: hits.filter((hit) => hit.endedSession).length,
      failedAgain: hits.filter((hit) => hit.failedAgain).length,
      movedOn: hits.filter((hit) => !hit.recovered && !hit.failedAgain && !hit.endedSession).length,
      fastRejected: hits.filter((hit) => hit.fastRejected).length,
      failedArgsBytes: median(
        hits.flatMap((hit) => (hit.argsBytes === null ? [] : [hit.argsBytes])),
      ),
      workedArgsBytes: median(worked.get(draft.toolId) ?? []),
      toolMs: hits.reduce((total, hit) => total + hit.tookMs, 0),
      costUsd: sumUsd(hits.map((hit) => hit.costUsd)),
      tokens: hits.reduce((total, hit) => total + hit.tokens, 0),
      firstSeenAt: hits[0]!.at,
      lastSeenAt: newest.at,
      incidents: findIncidents(hits, spanMs, t),
      examples: examplesOf(hits),
    };
  });
  return groups.sort(
    (a, b) => b.count - a.count || b.lastSeenAt - a.lastSeenAt || (a.id < b.id ? -1 : 1),
  );
}
