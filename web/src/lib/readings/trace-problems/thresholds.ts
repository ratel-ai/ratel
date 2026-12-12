/**
 * Every threshold the problem detectors read, env-overridable
 * (`TRACE_PROBLEMS_<NAME>`) so a deployment can tune one without a release.
 * Detectors take a {@link ProblemThresholds} argument defaulting to these, so
 * tests pin their own values. The defaults come from one production
 * export (326 sessions, 18,354 calls).
 */
export interface ProblemThresholds {
  /** After an error, the same tool succeeding within this many calls of the session counts as recovered. */
  recoveryLookahead: number;
  /** A failure this fast was turned down before the tool did any work: its arguments were checked and rejected. */
  fastRejectMs: number;
  /** A burst is one error in this many sessions... */
  burstMinSessions: number;
  /** ...this many times... */
  burstMinErrors: number;
  /** ...each no further than this from the one before. */
  burstWindowMs: number;
  /** A burst must be this many times denser than the error's own average rate. */
  burstRateMultiple: number;
  /** Retrying while failing is this many failures of one tool in a row. */
  retryMinFailures: number;
  /** Failures of one retry run are at most this far apart. */
  retryGapMs: number;
  /** One tool called this many times in a row is a repeated call. */
  repeatMinCalls: number;
  /** Calls of one repeated run are at most this far apart. */
  repeatGapMs: number;
  /** Going in circles is two or three tools run in the same order this many times in a row. */
  cycleMinRepeats: number;
  /** A call this long is slow whatever the tool. */
  slowCallMs: number;
  /** A call is also slow at this many times its tool's median, past {@link slowRelativeFloorMs}. */
  slowMedianMultiple: number;
  slowRelativeFloorMs: number;
  /** Calls a tool needs before its median is trusted. */
  slowMinToolCalls: number;
  /** Arguments over this many bytes are large. */
  largeArgsBytes: number;
  /** This many searches in a row, with no call between, is a search run. */
  searchRunMinSearches: number;
  /** A session whose last call is this long before the newest event of the window is over: it can have ended on a failure. */
  sessionOverMs: number;
  /** An issue is shown only once it was seen in this many sessions: one or two is a one-off, not something to fix. */
  minIssueSessions: number;
  /** A recovery path is at most this many other calls between a tool's failure and its next call that works. */
  recoveryMaxDetour: number;
  /** ...and is kept when its tools follow the failures this many times as often as the tool's successes. */
  recoveryMinLift: number;
  /** A segment (harness or agent) is compared once it has this many finished calls of the tool, and so are the others together. */
  segmentMinCalls: number;
  /** A segment's failure rate must be this many standard errors over the others'... */
  segmentMinZ: number;
  /** ...this many times theirs... */
  segmentMinRatio: number;
  /** ...and this much higher, as a share of calls (also the least rise of a change point's failure rate). */
  segmentMinGap: number;
  /** A change point needs this many finished calls of the tool on each side of the day it falls on... */
  changeMinCalls: number;
  /** ...this many full days after it and before it (a full day has {@link changeMinDayCalls} calls)... */
  changeMinDaysAfter: number;
  changeMinDaysBefore: number;
  changeMinDayCalls: number;
  /** ...the full days after it ranking this many rank-sum standard errors above the days before, as days... */
  changeMinDayZ: number;
  /** ...a rise of this many standard errors (rates) or rank-sum standard errors (waited time)... */
  changeMinZ: number;
  /** ...to this many times the level before... */
  changeMinRatio: number;
  /** ...and, for waited time, a median after it of at least this. */
  changeLatencyFloorMs: number;
  /** An error is worth a row once it is seen in this share of the sessions that called its tool... */
  importantReach: number;
  /** ...and an issue of any kind once it counts this many calls (failed, extra, repeated or sent again). */
  importantMinCalls: number;
  /** A detour is worth a row once it follows this share of its tool's failures. */
  importantDetourShare: number;
  /** A harness's failure rate, or a tool's after a change, must be this much over its control... */
  importantGap: number;
  /** ...and a harness's this many times the others'. */
  importantSegmentRatio: number;
  /** A burst is worth a row once it hit this many sessions at once. */
  importantBurstSessions: number;
}

/** A strictly positive number from `env`, else the fallback. */
function envNumber(
  name: string,
  fallback: number,
  env: Record<string, string | undefined>,
): number {
  const raw = env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * The thresholds, with any `TRACE_PROBLEMS_*` override the caller passes. The readings layer
 * reads no environment itself, so without an argument these are the defaults.
 */
export function resolveProblemThresholds(
  env: Record<string, string | undefined> = {},
): ProblemThresholds {
  const real = (name: string, fallback: number) =>
    envNumber(`TRACE_PROBLEMS_${name}`, fallback, env);
  const whole = (name: string, fallback: number) => Math.max(1, Math.floor(real(name, fallback)));
  return {
    recoveryLookahead: whole("RECOVERY_LOOKAHEAD", 5),
    fastRejectMs: whole("FAST_REJECT_MS", 5),
    burstMinSessions: whole("BURST_MIN_SESSIONS", 2),
    burstMinErrors: whole("BURST_MIN_ERRORS", 3),
    burstWindowMs: whole("BURST_WINDOW_MS", 10 * 60_000),
    burstRateMultiple: real("BURST_RATE_MULTIPLE", 4),
    retryMinFailures: whole("RETRY_MIN_FAILURES", 3),
    retryGapMs: whole("RETRY_GAP_MS", 10 * 60_000),
    repeatMinCalls: whole("REPEAT_MIN_CALLS", 4),
    repeatGapMs: whole("REPEAT_GAP_MS", 60_000),
    cycleMinRepeats: whole("CYCLE_MIN_REPEATS", 3),
    slowCallMs: whole("SLOW_CALL_MS", 30_000),
    slowMedianMultiple: real("SLOW_MEDIAN_MULTIPLE", 10),
    slowRelativeFloorMs: whole("SLOW_RELATIVE_FLOOR_MS", 5_000),
    slowMinToolCalls: whole("SLOW_MIN_TOOL_CALLS", 20),
    largeArgsBytes: whole("LARGE_ARGS_BYTES", 100_000),
    searchRunMinSearches: whole("SEARCH_RUN_MIN_SEARCHES", 3),
    sessionOverMs: whole("SESSION_OVER_MS", 30 * 60_000),
    minIssueSessions: whole("MIN_ISSUE_SESSIONS", 5),
    recoveryMaxDetour: whole("RECOVERY_MAX_DETOUR", 6),
    recoveryMinLift: real("RECOVERY_MIN_LIFT", 3),
    segmentMinCalls: whole("SEGMENT_MIN_CALLS", 30),
    segmentMinZ: real("SEGMENT_MIN_Z", 3),
    segmentMinRatio: real("SEGMENT_MIN_RATIO", 2),
    segmentMinGap: real("SEGMENT_MIN_GAP", 0.05),
    changeMinCalls: whole("CHANGE_MIN_CALLS", 30),
    changeMinDaysAfter: whole("CHANGE_MIN_DAYS_AFTER", 2),
    changeMinDaysBefore: whole("CHANGE_MIN_DAYS_BEFORE", 3),
    changeMinDayCalls: whole("CHANGE_MIN_DAY_CALLS", 10),
    changeMinDayZ: real("CHANGE_MIN_DAY_Z", 2.5),
    changeMinZ: real("CHANGE_MIN_Z", 4),
    changeMinRatio: real("CHANGE_MIN_RATIO", 2),
    changeLatencyFloorMs: whole("CHANGE_LATENCY_FLOOR_MS", 1_000),
    importantReach: real("IMPORTANT_REACH", 0.1),
    importantMinCalls: whole("IMPORTANT_MIN_CALLS", 10),
    importantDetourShare: real("IMPORTANT_DETOUR_SHARE", 0.2),
    importantGap: real("IMPORTANT_GAP", 0.1),
    importantSegmentRatio: real("IMPORTANT_SEGMENT_RATIO", 3),
    importantBurstSessions: whole("IMPORTANT_BURST_SESSIONS", 3),
  };
}

export const DEFAULT_PROBLEM_THRESHOLDS: ProblemThresholds = resolveProblemThresholds();
