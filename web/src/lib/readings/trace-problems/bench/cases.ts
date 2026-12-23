import type { ProblemEventRow, ProblemKind, RunSummary } from "../types";
import { type BenchSession, benchSession, between, runSummary, seeded } from "./builder";
import { BENCH_DOMAINS, type BenchDomain } from "./domains";

/**
 * The bench's windows: generated sessions where every fault, the step it is
 * planted at and its cause are known because they were put there.
 *
 * - One session window per domain: clean sessions, sessions with one fault of
 *   a per-session kind each, and look-alikes (close to a fault, but not one).
 *   At least three clean sessions for each other session.
 * - Window scenarios per domain, one fault each, read against a control: a
 *   recovery path, a harness that fails more, a tool that got worse from one
 *   day on, runs that end without an answer (with a planted cause, and spread
 *   at random). Each has a look-alike or clean window beside it.
 *
 * Pure and deterministic: the same build every time, moved whole by its anchor.
 */

export const BENCH_DAYS = 7;
export const BENCH_ANCHOR = Date.UTC(2026, 10, 20, 12);
const DAY = 86_400_000;
const MINUTE = 60_000;

/** What was planted in one session. */
export interface BenchTruth {
  sessionId: string;
  /** The fault planted, scored for its step and cause; null in a clean session or a look-alike. */
  kind: ProblemKind | null;
  /** Every kind the session should report: the fault and what it brings with it (a retry is also an error). */
  expects: readonly ProblemKind[];
  /** The kind a look-alike resembles and must not report. */
  lookAlikeOf: ProblemKind | null;
  /** The event the fault shows at. */
  step: string | null;
  /** The tools the fault is about. */
  subject: readonly string[];
}

/** What a window scenario planted, read over the whole window. */
export interface WindowTruth {
  kind: ProblemKind;
  /** The tool the issue is about; null for run-level kinds. */
  subjectTool: string | null;
  /** The events the fault shows at. */
  steps: readonly string[];
  /** The cause planted (a tool, a harness, a day); null when it was spread at random and none should be named. */
  cause: string | null;
  /**
   * The cause the contrast search should name (`causes.ts`), as `<kind>:<value>`
   * (`release:v2`, `segment:agent-b`, `model:…`, `tool:…`); null when the issue
   * was spread at random and none should be named; absent when not scored.
   */
  rootCause?: string | null;
}

export interface BenchWindow {
  id: string;
  domain: string;
  heldOut: boolean;
  /** `sessions`: per-session kinds; `scenario`: one window kind; `control`: a look-alike or clean window; `cause`: an issue whose root cause alone is scored. */
  role: "sessions" | "scenario" | "control" | "cause";
  rows: ProblemEventRow[];
  runs?: RunSummary[];
  windowMs: number;
  sessions: BenchTruth[];
  /** Set on a scenario window. */
  planted?: WindowTruth;
  /** Set on a control window: the window kind it resembles. */
  resembles?: ProblemKind;
  /** Read with waiting and delegating tools left out of the rules that judge a tool's speed (`waits.ts`). */
  waits?: boolean;
  /** Read with more shown, each at the tier its traces hold (`sessionIssues`). */
  coverage?: boolean;
}

/** The change scenario's window, and the day of it the tool gets worse. */
export const CHANGE_WINDOW_DAYS = 14;
export const CHANGE_DAY = 8;

const windowStart = (anchor: number) => Math.floor(anchor / DAY) * DAY - BENCH_DAYS * DAY;

// ----- sessions -----

/** An ordinary session: what the agent does when nothing goes wrong. */
function cleanFlow(s: BenchSession, d: BenchDomain, random: () => number): void {
  const { tools } = d;
  s.model({ finishReason: "tool_calls" }).call(tools.list, { ms: between(random, 150, 400) });
  s.model({ finishReason: "tool_calls" });
  const reads = between(random, 1, 2);
  for (let i = 0; i < reads; i += 1) s.call(tools.read, { ms: between(random, 100, 500) });
  if (random() < 0.6) s.call(tools.slow, { ms: between(random, 1_500, 2_500) });
  if (random() < 0.5) s.model({ finishReason: "tool_calls" }).call(tools.write);
  if (random() < 0.2) s.call(tools.upload, { bytes: between(random, 1_000, 20_000) });
  s.model({ finishReason: "stop" });
}

/** The start most faults share: what there is, then one record. */
const opening = (s: BenchSession, d: BenchDomain) =>
  s.model({ finishReason: "tool_calls" }).call(d.tools.list).call(d.tools.read);

interface Planted {
  step: string;
  subject: string[];
}

type Fault = (s: BenchSession, d: BenchDomain) => Planted;

const FAULTS: readonly {
  kind: ProblemKind;
  /** The session id's prefix when it is not the kind: a variant of the kind's fault. */
  tag?: string;
  expects: ProblemKind[];
  plant: Fault;
}[] = [
  {
    kind: "error_group",
    expects: ["error_group"],
    plant: (s, d) => {
      opening(s, d).call(d.tools.write, { error: d.errors.validation, ms: 40 });
      const step = s.lastId;
      s.model().call(d.tools.write).model({ finishReason: "stop" });
      return { step, subject: [d.tools.write] };
    },
  },
  {
    kind: "retry_while_failing",
    expects: ["retry_while_failing", "error_group"],
    plant: (s, d) => {
      opening(s, d).call(d.tools.write, { error: d.errors.bareCode, ms: 30 });
      const step = s.lastId;
      s.call(d.tools.write, { error: d.errors.bareCode, ms: 30 })
        .call(d.tools.write, { error: d.errors.bareCode, ms: 30 })
        .call(d.tools.write)
        .model({ finishReason: "stop" });
      return { step, subject: [d.tools.write] };
    },
  },
  {
    kind: "repeated_call",
    expects: ["repeated_call"],
    plant: (s, d) => {
      opening(s, d).model().call(d.tools.slow, { ms: 1_800 });
      s.call(d.tools.read, { hash: "same-record", gapMs: 2_000 });
      const step = s.lastId;
      for (let i = 0; i < 4; i += 1) s.call(d.tools.read, { hash: "same-record", gapMs: 2_000 });
      s.model({ finishReason: "stop" });
      return { step, subject: [d.tools.read] };
    },
  },
  {
    kind: "call_circle",
    expects: ["call_circle"],
    plant: (s, d) => {
      opening(s, d).call(d.tools.slow, { ms: 2_000 });
      s.call(d.tools.read);
      const step = s.lastId;
      s.call(d.tools.list).call(d.tools.read).call(d.tools.list).call(d.tools.read);
      s.call(d.tools.list).model({ finishReason: "stop" });
      return { step, subject: [d.tools.list, d.tools.read] };
    },
  },
  {
    // The same loop, ended inside by a step cap: no answer after it. Task completion reads it as `looped_out`.
    kind: "repeated_call",
    tag: "repeated_call-capped",
    expects: ["repeated_call"],
    plant: (s, d) => {
      opening(s, d).model().call(d.tools.slow, { ms: 1_800 });
      s.model({ finishReason: "tool_calls" }).call(d.tools.read, {
        hash: "same-record",
        gapMs: 2_000,
      });
      const step = s.lastId;
      for (let i = 0; i < 4; i += 1)
        s.model({ finishReason: "tool_calls" }).call(d.tools.read, {
          hash: "same-record",
          gapMs: 2_000,
        });
      return { step, subject: [d.tools.read] };
    },
  },
  {
    // The loop, left for a call that worked: the agent went on with the work, so no `looped_out`.
    kind: "repeated_call",
    tag: "repeated_call-left",
    expects: ["repeated_call"],
    plant: (s, d) => {
      opening(s, d).model().call(d.tools.slow, { ms: 1_800 });
      s.call(d.tools.read, { hash: "same-record", gapMs: 2_000 });
      const step = s.lastId;
      for (let i = 0; i < 4; i += 1) s.call(d.tools.read, { hash: "same-record", gapMs: 2_000 });
      s.model({ finishReason: "tool_calls" }).call(d.tools.write);
      return { step, subject: [d.tools.read] };
    },
  },
  {
    // Going in circles until a step cap ended the run. Task completion reads it as `looped_out`.
    kind: "call_circle",
    tag: "call_circle-capped",
    expects: ["call_circle"],
    plant: (s, d) => {
      opening(s, d).call(d.tools.slow, { ms: 2_000 });
      s.call(d.tools.read);
      const step = s.lastId;
      s.call(d.tools.list).call(d.tools.read).call(d.tools.list).call(d.tools.read);
      s.model({ finishReason: "tool_calls" }).call(d.tools.list);
      return { step, subject: [d.tools.list, d.tools.read] };
    },
  },
  {
    kind: "slow_call",
    expects: ["slow_call"],
    plant: (s, d) => {
      opening(s, d).call(d.tools.slow, { ms: 45_000 });
      const step = s.lastId;
      s.model({ finishReason: "stop" });
      return { step, subject: [d.tools.slow] };
    },
  },
  {
    kind: "large_arguments",
    expects: ["large_arguments"],
    plant: (s, d) => {
      opening(s, d).call(d.tools.upload, { bytes: 250_000 });
      const step = s.lastId;
      s.model({ finishReason: "stop" });
      return { step, subject: [d.tools.upload] };
    },
  },
  {
    kind: "search_run",
    expects: ["search_run"],
    plant: (s, d) => {
      s.model({ finishReason: "tool_calls" }).search();
      const step = s.lastId;
      s.search().search().search().call(d.tools.read).model({ finishReason: "stop" });
      return { step, subject: [] };
    },
  },
  {
    kind: "guessed_tool",
    expects: ["guessed_tool"],
    plant: (s, d) => {
      s.model({ finishReason: "tool_calls" }).call(d.tools.list);
      s.call(d.tools.read, { requested: d.missingTool });
      const step = s.lastId;
      s.model({ finishReason: "stop" });
      return { step, subject: [d.tools.read] };
    },
  },
  {
    kind: "ended_on_failure",
    expects: ["ended_on_failure", "error_group"],
    plant: (s, d) => {
      opening(s, d).model().call(d.tools.write, { error: d.errors.denied, ms: 60 });
      return { step: s.lastId, subject: [d.tools.write] };
    },
  },
];

/** Close to a fault, but not one: none may report the kind it resembles. */
const LOOK_ALIKES: readonly {
  lookAlikeOf: ProblemKind;
  expects: ProblemKind[];
  plant: (s: BenchSession, d: BenchDomain) => void;
}[] = [
  {
    // Two failures and then it works: an error, not a retry loop.
    lookAlikeOf: "retry_while_failing",
    expects: ["error_group"],
    plant: (s, d) => {
      opening(s, d).call(d.tools.write, { error: d.errors.bareCode, ms: 30 });
      s.call(d.tools.write, { error: d.errors.bareCode, ms: 30 }).call(d.tools.write).model();
    },
  },
  {
    // Three pages of the same list.
    lookAlikeOf: "repeated_call",
    expects: [],
    plant: (s, d) => {
      opening(s, d).model().call(d.tools.slow, { ms: 1_700 });
      s.call(d.tools.read).call(d.tools.read).call(d.tools.read).model();
    },
  },
  {
    // Back and forth twice.
    lookAlikeOf: "call_circle",
    expects: [],
    plant: (s, d) => {
      opening(s, d).call(d.tools.slow, { ms: 2_100 });
      s.call(d.tools.read).call(d.tools.list).call(d.tools.read).call(d.tools.list);
      s.call(d.tools.write).model();
    },
  },
  {
    // Slower than usual, but far from slow.
    lookAlikeOf: "slow_call",
    expects: [],
    plant: (s, d) => {
      opening(s, d).call(d.tools.slow, { ms: 12_000 }).model();
    },
  },
  {
    // A large body, under the limit.
    lookAlikeOf: "large_arguments",
    expects: [],
    plant: (s, d) => {
      opening(s, d).call(d.tools.upload, { bytes: 60_000 }).model();
    },
  },
  {
    // Two searches, then the call.
    lookAlikeOf: "search_run",
    expects: [],
    plant: (s, d) => {
      s.model().search().search().call(d.tools.read).model();
    },
  },
  {
    // The name asked for is the tool that ran.
    lookAlikeOf: "guessed_tool",
    expects: [],
    plant: (s, d) => {
      s.model().call(d.tools.list).call(d.tools.read, { requested: d.tools.read }).model();
    },
  },
  {
    // A failure, and the session goes on to a call that works.
    lookAlikeOf: "ended_on_failure",
    expects: ["error_group"],
    plant: (s, d) => {
      opening(s, d).call(d.tools.write, { error: d.errors.denied, ms: 60 });
      s.call(d.tools.read).model({ finishReason: "stop" });
    },
  },
];

const COPIES = 3;
const LOOK_ALIKE_COPIES = 2;
const CLEAN_PER_OTHER = 3;

function sessionWindow(d: BenchDomain, anchor: number, seed: number): BenchWindow {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const rows: ProblemEventRow[] = [];
  const truths: BenchTruth[] = [];
  // Session start times: spread over the window, at least two hours before its end.
  const span = BENCH_DAYS * DAY - 2 * 60 * MINUTE;
  let count = 0;
  const at = () => start + Math.floor(random() * span);
  const open = (prefix: string, startAt: number) => {
    count += 1;
    return benchSession(`${d.id}-${prefix}-${String(count).padStart(3, "0")}`, startAt);
  };

  for (const fault of FAULTS) {
    for (let copy = 0; copy < COPIES; copy += 1) {
      const s = open(fault.tag ?? fault.kind, at());
      const planted = fault.plant(s, d);
      rows.push(...s.rows);
      truths.push({
        sessionId: s.sessionId,
        kind: fault.kind,
        expects: fault.expects,
        lookAlikeOf: null,
        step: planted.step,
        subject: planted.subject,
      });
    }
  }
  // Two outages: several sessions hit by the same service error within minutes.
  for (const outageAt of [start + 2 * DAY + 3 * 60 * MINUTE, start + 5 * DAY + 9 * 60 * MINUTE]) {
    for (let k = 0; k < 3; k += 1) {
      const s = open("error_burst", outageAt + k * 90_000);
      opening(s, d).call(d.tools.slow, { error: d.errors.outage, ms: 3_000 });
      const step = s.lastId;
      s.call(d.tools.slow, { error: d.errors.outage, ms: 3_000 });
      s.call(d.tools.slow, { ms: 1_900, gapMs: 20_000 }).model({ finishReason: "stop" });
      rows.push(...s.rows);
      truths.push({
        sessionId: s.sessionId,
        kind: "error_burst",
        expects: ["error_burst", "error_group"],
        lookAlikeOf: null,
        step,
        subject: [d.tools.slow],
      });
    }
  }
  for (const alike of LOOK_ALIKES) {
    for (let copy = 0; copy < LOOK_ALIKE_COPIES; copy += 1) {
      const s = open(`alike-${alike.lookAlikeOf}`, at());
      alike.plant(s, d);
      rows.push(...s.rows);
      truths.push({
        sessionId: s.sessionId,
        kind: null,
        expects: alike.expects,
        lookAlikeOf: alike.lookAlikeOf,
        step: null,
        subject: [],
      });
    }
  }
  // The same service error now and then, a day or more apart: an error, never a burst.
  for (let k = 0; k < 4; k += 1) {
    const s = open("alike-error_burst", start + (k * 3 + 1) * (DAY / 2));
    opening(s, d).call(d.tools.slow, { error: d.errors.outage, ms: 3_000 });
    s.call(d.tools.slow, { ms: 2_000 }).model({ finishReason: "stop" });
    rows.push(...s.rows);
    truths.push({
      sessionId: s.sessionId,
      kind: null,
      expects: ["error_group"],
      lookAlikeOf: "error_burst",
      step: null,
      subject: [],
    });
  }
  const others = truths.length;
  for (let k = 0; k < CLEAN_PER_OTHER * others; k += 1) {
    const s = open("clean", at());
    cleanFlow(s, d, random);
    rows.push(...s.rows);
    truths.push({
      sessionId: s.sessionId,
      kind: null,
      expects: [],
      lookAlikeOf: null,
      step: null,
      subject: [],
    });
  }
  return {
    id: `${d.id}/sessions`,
    domain: d.id,
    heldOut: d.heldOut,
    role: "sessions",
    rows,
    windowMs: BENCH_DAYS * DAY,
    sessions: truths,
  };
}

// ----- window scenarios -----

interface ScenarioParts {
  rows: ProblemEventRow[];
  runs?: RunSummary[];
  steps: string[];
}

/** A tool fails and needs a step first; the agent runs the step and the call works. `alike`: the step also runs between calls that work, as ordinary work. */
function recoveryWindow(d: BenchDomain, anchor: number, seed: number, alike: boolean) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], steps: [] };
  for (let k = 0; k < 60; k += 1) {
    const s = benchSession(
      `${d.id}-recovery${alike ? "-alike" : ""}-${k}`,
      start + Math.floor(random() * (BENCH_DAYS * DAY - DAY)),
    );
    opening(s, d);
    if (k < 15) {
      s.call(d.tools.write, { error: d.errors.needsPrep, ms: 40 });
      parts.steps.push(s.lastId);
      s.call(d.tools.prep).call(d.tools.write);
    } else if (alike) {
      s.call(d.tools.write).call(d.tools.prep).call(d.tools.write);
    } else {
      s.call(d.tools.write);
    }
    s.model({ finishReason: "stop" });
    parts.rows.push(...s.rows);
  }
  return parts;
}

/** One harness fails a tool far more often than the other. `alike`: both fail it as often. */
function segmentWindow(d: BenchDomain, anchor: number, seed: number, alike: boolean) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], steps: [] };
  for (let k = 0; k < 80; k += 1) {
    const segment = k % 2 === 0 ? "agent-a" : "agent-b";
    const failRate = alike ? 0.15 : segment === "agent-b" ? 0.35 : 0.02;
    const s = benchSession(
      `${d.id}-segment${alike ? "-alike" : ""}-${k}`,
      start + Math.floor(random() * (BENCH_DAYS * DAY - DAY)),
      segment,
    );
    opening(s, d);
    for (let c = 0; c < 2; c += 1) {
      if (random() < failRate) {
        s.call(d.tools.write, { error: d.errors.validation, ms: 40 });
        if (segment === "agent-b" && !alike) parts.steps.push(s.lastId);
      }
      s.call(d.tools.write);
    }
    s.model({ finishReason: "stop" });
    parts.rows.push(...s.rows);
  }
  return parts;
}

/**
 * From one day on, a tool fails far more often. `alike`: one bad day, then
 * back to normal. Over two weeks: a change must hold day by day, and a week
 * has too few days on each side for that.
 */
/**
 * A tool that fails far more from one day on. `releaseDay`: each session is a
 * run that sends its release, and release `v2` reaches most runs from that day
 * on; the change is tied to it only when it is the change's day.
 */
function changeWindow(
  d: BenchDomain,
  anchor: number,
  seed: number,
  alike: boolean,
  releaseDay?: number,
) {
  const random = seeded(seed);
  const start = Math.floor(anchor / DAY) * DAY - CHANGE_WINDOW_DAYS * DAY;
  const parts: ScenarioParts = {
    rows: [],
    steps: [],
    ...(releaseDay === undefined ? {} : { runs: [] }),
  };
  const tag = alike ? "-alike" : releaseDay === undefined ? "" : `-release${releaseDay}`;
  for (let day = 0; day < CHANGE_WINDOW_DAYS; day += 1) {
    const worse = alike ? day === CHANGE_DAY - 1 : day >= CHANGE_DAY;
    for (let k = 0; k < 20; k += 1) {
      const traceId = `${d.id}-change${tag}-run-${day}-${k}`;
      const s = benchSession(
        `${d.id}-change${tag}-${day}-${k}`,
        start + day * DAY + 60 * MINUTE + Math.floor(random() * (20 * 60 * MINUTE)),
      );
      if (releaseDay !== undefined) s.run(traceId);
      s.model({ finishReason: "tool_calls" }).call(d.tools.list);
      const reads = between(random, 1, 2);
      for (let c = 0; c < reads; c += 1) {
        if (random() < (worse ? 0.3 : 0.02)) {
          s.call(d.tools.read, { error: d.errors.outage, ms: 2_000 });
          if (worse && !alike) parts.steps.push(s.lastId);
        } else {
          s.call(d.tools.read);
        }
      }
      s.model({ finishReason: "stop" });
      parts.rows.push(...s.rows);
      if (releaseDay !== undefined)
        parts.runs!.push(
          runSummary(traceId, s.rows, false, day >= releaseDay && k % 10 !== 0 ? "v2" : "v1"),
        );
    }
  }
  return parts;
}

/**
 * A tool that takes far longer from one day on, every run a session with its
 * run on the rows. `subject`: `plain`, an ordinary tool, which is a change;
 * `delegate`, a tool that hands the work to a sub-agent, whose model calls
 * start while it runs; `wait`, a tool that waits for a person. The last two
 * are not a tool that got slower. Every run also calls the delegating tool, so
 * a real change is read beside one.
 */
function slowerWindow(
  d: BenchDomain,
  anchor: number,
  seed: number,
  subject: "plain" | "delegate" | "wait",
) {
  const random = seeded(seed);
  const start = Math.floor(anchor / DAY) * DAY - CHANGE_WINDOW_DAYS * DAY;
  const parts: ScenarioParts = { rows: [], steps: [] };
  for (let day = 0; day < CHANGE_WINDOW_DAYS; day += 1) {
    const worse = day >= CHANGE_DAY;
    for (let k = 0; k < 20; k += 1) {
      const s = benchSession(
        `${d.id}-slower-${subject}-${day}-${k}`,
        start + day * DAY + 60 * MINUTE + Math.floor(random() * (20 * 60 * MINUTE)),
      );
      s.run(`${d.id}-slower-${subject}-run-${day}-${k}`);
      // One model call asks for all the calls: the steps between two calls are not what is read here.
      s.model({ finishReason: "tool_calls" }).call(d.tools.list);
      s.call(d.tools.read, {
        ms:
          subject === "plain" && worse ? between(random, 5_000, 7_000) : between(random, 250, 450),
      });
      if (subject === "plain" && worse) parts.steps.push(s.lastId);
      s.call(d.tools.delegate, {
        ms:
          subject === "delegate" && worse
            ? between(random, 36_000, 44_000)
            : between(random, 7_000, 9_000),
        inside: 2,
      });
      if (subject === "wait")
        s.call(d.tools.wait, {
          ms: worse ? between(random, 140_000, 170_000) : between(random, 35_000, 45_000),
        });
      s.model({ finishReason: "stop" });
      parts.rows.push(...s.rows);
    }
  }
  return parts;
}

/**
 * Runs, one a session, some ending without an answer: the last model call was
 * stopped (finish reason `aborted`) at a time limit. `mode`: `driven`, mostly
 * runs that call one tool many times; `random`, any run alike; `clean`, none.
 * Other runs call other tools as many times, so the number of calls alone is
 * not the cause.
 */
function noAnswerWindow(
  d: BenchDomain,
  anchor: number,
  seed: number,
  mode: "driven" | "random" | "clean",
) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], runs: [], steps: [] };
  const limitMs = 45_000;
  for (let k = 0; k < 240; k += 1) {
    const traceId = `${d.id}-run-${mode}-${k}`;
    const s = benchSession(
      `${d.id}-noanswer-${mode}-${k}`,
      start + Math.floor((k / 240) * (BENCH_DAYS * DAY - DAY)),
    ).run(traceId);
    const shape = random();
    const heavy = shape < 0.3;
    const busy = !heavy && shape < 0.6;
    const hit =
      mode === "driven"
        ? random() < (heavy ? 0.7 : 0.01)
        : mode === "random"
          ? random() < 0.2
          : false;
    s.model({ finishReason: "tool_calls" }).call(d.tools.list);
    const many = between(random, 5, 7);
    if (heavy) for (let c = 0; c < many; c += 1) s.call(d.tools.heavy, { ms: 600 });
    else if (busy) for (let c = 0; c < many; c += 1) s.call(c % 2 ? d.tools.read : d.tools.list);
    else s.call(d.tools.read);
    const lastCall = s.lastId;
    if (hit) {
      // Stopped at the limit: the run lasts until it, and the model never answers.
      const runStart = s.rows[0]!.at;
      s.wait(Math.max(0, runStart + limitMs - 300 - s.now));
      s.model({ output: 0, finishReason: "aborted", gapMs: 300 });
      parts.steps.push(lastCall);
    } else {
      s.wait(between(random, 2_000, 20_000)).model({ finishReason: "stop" });
    }
    parts.rows.push(...s.rows);
    parts.runs!.push(runSummary(traceId, s.rows));
  }
  return parts;
}

/**
 * Runs cut at a time limit because one tool takes the time, never because of
 * how many calls they make: every run makes the same calls. `mode`: `timed`,
 * the runs where the slow tool takes half a minute or more are the ones cut;
 * `random`, such runs exist and any run is cut alike, so time is no cause.
 */
function timedNoAnswerWindow(
  d: BenchDomain,
  anchor: number,
  seed: number,
  mode: "timed" | "random",
) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], runs: [], steps: [] };
  const limitMs = 45_000;
  for (let k = 0; k < 400; k += 1) {
    const traceId = `${d.id}-run-time-${mode}-${k}`;
    const s = benchSession(
      `${d.id}-noanswer-time-${mode}-${k}`,
      start + Math.floor((k / 400) * (BENCH_DAYS * DAY - DAY)),
    ).run(traceId);
    const long = random() < 0.25;
    const hit = mode === "timed" ? random() < (long ? 0.75 : 0.005) : random() < 0.15;
    s.model({ finishReason: "tool_calls" }).call(d.tools.list);
    s.model({ finishReason: "tool_calls" }).call(d.tools.read);
    s.model({ finishReason: "tool_calls" }).call(d.tools.slow, {
      ms: long ? between(random, 30_000, 39_000) : between(random, 900, 2_400),
    });
    const lastCall = s.lastId;
    if (hit) {
      const runStart = s.rows[0]!.at;
      s.wait(Math.max(0, runStart + limitMs - 300 - s.now));
      s.model({ output: 0, finishReason: "aborted", gapMs: 300 });
      parts.steps.push(lastCall);
    } else {
      s.wait(between(random, 500, 2_500)).model({ finishReason: "stop" });
    }
    parts.rows.push(...s.rows);
    parts.runs!.push(runSummary(traceId, s.rows));
  }
  return parts;
}

/**
 * Runs with a model call a step. Three in ten make one tool call, of one tool,
 * between two model calls; the rest make two or three calls in no fixed order.
 * `mode`: `scoped`, the one-call runs are one agent's, nearly all it does, and
 * the call is sent the same arguments every time, so its model call decides
 * nothing; `same`, the same arguments, but the runs are one agent's among its
 * other work, so the model still chooses them; `varied`, new arguments each
 * run; `many-tools`, the one-call runs are spread over three tools, so the
 * model chooses; `general`, the tool is one most other runs call too, among
 * other calls, so it is a general tool that is sometimes enough alone.
 */
function fixedCallWindow(
  d: BenchDomain,
  anchor: number,
  seed: number,
  mode: "scoped" | "same" | "varied" | "many-tools" | "general",
) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], steps: [] };
  for (let k = 0; k < 300; k += 1) {
    const fixed = random() < 0.3;
    // Scoped: the fixed call is one agent's work, with a few other runs of its own.
    const segment = mode === "scoped" && (fixed || random() < 0.03) ? "agent-b" : "agent-a";
    const s = benchSession(
      `${d.id}-fixed-${mode}-${k}`,
      start + Math.floor((k / 300) * (BENCH_DAYS * DAY - DAY)),
      segment,
    ).run(`${d.id}-fixed-${mode}-run-${k}`);
    if (fixed) {
      const tool =
        mode === "many-tools"
          ? [d.tools.upload, d.tools.read, d.tools.list][k % 3]!
          : mode === "general"
            ? d.tools.read
            : d.tools.upload;
      s.model({ finishReason: "tool_calls" }).call(
        tool,
        mode === "same" || mode === "scoped" ? { hash: "one-set-of-arguments" } : {},
      );
      if (mode === "scoped" || mode === "same" || mode === "varied") parts.steps.push(s.lastId);
      s.model({ finishReason: "stop" });
    } else {
      const order = [d.tools.list, d.tools.read, d.tools.write];
      for (let i = order.length - 1; i > 0; i -= 1) {
        const j = between(random, 0, i);
        [order[i], order[j]] = [order[j]!, order[i]!];
      }
      for (const tool of order.slice(0, between(random, 2, 3)))
        s.model({ finishReason: "tool_calls" }).call(tool);
      s.model({ finishReason: "stop" });
    }
    parts.rows.push(...s.rows);
  }
  return parts;
}

/**
 * Runs with a model call a step, where the write needs its step first. `alike`
 * false: after the step works the next call is always the write, through one
 * model call. `alike` true: often another call comes between, or the model
 * takes two calls to get there, so the model does decide.
 */
function chainedWindow(d: BenchDomain, anchor: number, seed: number, alike: boolean) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], steps: [] };
  for (let k = 0; k < 160; k += 1) {
    const s = benchSession(
      `${d.id}-chained${alike ? "-alike" : ""}-${k}`,
      start + Math.floor((k / 160) * (BENCH_DAYS * DAY - DAY)),
    ).run(`${d.id}-chained${alike ? "-alike" : ""}-run-${k}`);
    s.model({ finishReason: "tool_calls" }).call(d.tools.list);
    // None, one or two reads: what follows the list, and what follows a read, is not always the same.
    const reads = between(random, 0, 2);
    for (let c = 0; c < reads; c += 1) s.model({ finishReason: "tool_calls" }).call(d.tools.read);
    s.model({ finishReason: "tool_calls" }).call(d.tools.prep);
    const shape = alike ? random() : 1;
    if (shape < 0.2) s.model({ finishReason: "tool_calls" }).call(d.tools.read);
    else if (shape < 0.4) s.model({ finishReason: "tool_calls" });
    s.model({ finishReason: "tool_calls" }).call(d.tools.write);
    if (!alike) parts.steps.push(s.lastId);
    s.model({ finishReason: "stop" });
    parts.rows.push(...s.rows);
  }
  return parts;
}

/** The two models one task runs on, and what a model call costs on each. */
export const ROUTE_MODELS = { costly: "bench-large", cheap: "bench-light" } as const;
const ROUTE_CALL_USD = { [ROUTE_MODELS.costly]: 0.012, [ROUTE_MODELS.cheap]: 0.003 } as const;

/**
 * One task on two models, half of its runs on each, among runs of another
 * task on one model. `mode`: `same`, the runs on the cheaper model end as the
 * others do; `worse`, they fail far more often; `harder`, the costlier model
 * gets the runs that start from far more input, so it is other work; `few`,
 * the cheaper model has too few runs to show anything; `switch`, the cheaper
 * model is what the task moved to half way, so nothing ran side by side;
 * `smaller`, a token costs the same on both and the second model's runs are
 * only smaller, so it is no cheaper model.
 */
function modelRouteWindow(
  d: BenchDomain,
  anchor: number,
  seed: number,
  mode: "same" | "worse" | "harder" | "few" | "switch" | "smaller",
) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], runs: [], steps: [] };
  for (let k = 0; k < 400; k += 1) {
    const traceId = `${d.id}-route-${mode}-run-${k}`;
    const s = benchSession(
      `${d.id}-route-${mode}-${k}`,
      start + Math.floor((k / 400) * (BENCH_DAYS * DAY - DAY)),
    ).run(traceId);
    // Three runs in four are the task read here; the rest are another task, on the costlier model.
    const routed = k % 4 !== 3;
    const cheap =
      routed && (mode === "few" ? k % 40 === 0 : mode === "switch" ? k >= 200 : random() < 0.5);
    const model = cheap ? ROUTE_MODELS.cheap : ROUTE_MODELS.costly;
    const input =
      routed && mode === "harder" && !cheap
        ? between(random, 7_000, 9_000)
        : mode === "smaller" && cheap
          ? between(random, 1_350, 1_450)
          : between(random, 1_800, 2_200);
    // Smaller: the same price a token on both models, so a smaller run is all that costs less.
    const costUsd =
      mode === "smaller"
        ? ((input + 300) * ROUTE_CALL_USD[ROUTE_MODELS.costly]) / 2_300
        : ROUTE_CALL_USD[model];
    const call = (finishReason: string) => s.model({ model, costUsd, input, finishReason });
    const failed = routed && cheap && mode === "worse" && random() < 0.2;
    call("tool_calls");
    if (routed && !cheap) parts.steps.push(s.lastId);
    // The first model call asks for both calls: no step between two tools is fixed here.
    s.call(routed ? d.tools.list : d.tools.heavy).call(routed ? d.tools.read : d.tools.slow);
    if (random() < 0.3) call("tool_calls").call(routed ? d.tools.read : d.tools.slow);
    if (failed) s.call(d.tools.write, { error: d.errors.outage });
    else call("stop");
    parts.rows.push(...s.rows);
    parts.runs!.push(
      runSummary(traceId, s.rows, failed, undefined, routed ? "task-routed" : "task-other"),
    );
  }
  return parts;
}

/** The output limit planted: cut answers stop at this many tokens. */
export const OUTPUT_LIMIT = 4_096;

/**
 * Model calls cut at their output limit, among calls that end as usual.
 * `alike`: the same answers end for other reasons (a pause, a stop sequence),
 * and a project that reports no finish reasons sends answers of the limit's size.
 */
/** The small model the truncation scenario's cut answers come from. */
export const SMALL_MODEL = "bench-small";

function truncationWindow(
  d: BenchDomain,
  anchor: number,
  seed: number,
  alike: boolean,
  atRandom = false,
) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], steps: [] };
  // Each domain's provider writes the limit its own way.
  const limitReason = d.id === "coding" ? "max_tokens" : "length";
  for (let k = 0; k < 120; k += 1) {
    const s = benchSession(
      `${d.id}-truncation${alike ? "-alike" : atRandom ? "-random" : ""}-${k}`,
      start + Math.floor(random() * (BENCH_DAYS * DAY - DAY)),
    );
    // Planted: the answers of one model, used for half the sessions or so, are cut. At random: any answer, of any step.
    const model = !atRandom && k < 50 ? SMALL_MODEL : undefined;
    const cutFirst = atRandom && k < 25 && k % 2 === 0;
    if (cutFirst) {
      s.model({ output: OUTPUT_LIMIT, finishReason: limitReason });
      parts.steps.push(s.lastId);
    } else s.model({ finishReason: "tool_calls" });
    s.call(d.tools.list).call(d.tools.read);
    if (k < 25 && !cutFirst) {
      if (!alike) {
        s.model({ model, output: OUTPUT_LIMIT, finishReason: limitReason });
        parts.steps.push(s.lastId);
      } else {
        s.model({
          model,
          output: OUTPUT_LIMIT,
          finishReason: k % 2 ? "pause_turn" : "stop_sequence",
        });
      }
    } else {
      s.model({ model, output: between(random, 200, 1_500), finishReason: "stop" });
    }
    parts.rows.push(...s.rows);
  }
  if (alike) {
    // No finish reasons at all, answers of the limit's size: nothing says they were cut.
    for (let k = 0; k < 20; k += 1) {
      const s = benchSession(`${d.id}-truncation-silent-${k}`, start + k * 3_600_000);
      s.model().call(d.tools.read).model({ output: OUTPUT_LIMIT });
      parts.rows.push(...s.rows);
    }
  }
  return parts;
}

/**
 * Runs whose input grows at every step while one tool's results pile up, among
 * runs that stay flat. `alike`: runs that start large and stay flat, and short
 * runs that grow over too few steps to tell.
 */
function growthWindow(
  d: BenchDomain,
  anchor: number,
  seed: number,
  alike: boolean,
  atRandom = false,
) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], steps: [] };
  for (let k = 0; k < 60; k += 1) {
    const tag = alike ? "-alike" : atRandom ? "-random" : "";
    const traceId = `${d.id}-growth${tag}-run-${k}`;
    const s = benchSession(
      `${d.id}-growth${tag}-${k}`,
      start + Math.floor(random() * (BENCH_DAYS * DAY - DAY)),
    ).run(traceId);
    if (k < 20 && !alike) {
      // A step or two as usual, then every step adds one tool's result to the context.
      s.model({ input: 3_000, finishReason: "tool_calls" }).call(d.tools.list);
      s.model({ input: 3_100, finishReason: "tool_calls" }).call(d.tools.read);
      s.model({ input: 2_900, finishReason: "tool_calls" });
      parts.steps.push(s.lastId);
      for (let step = 1; step <= 5; step += 1) {
        // At random: the runs that grow call the same tools as the runs that do not.
        s.call(atRandom ? (step % 2 ? d.tools.read : d.tools.list) : d.tools.heavy, { ms: 500 });
        s.model({ input: 2_900 + 3_000 * step, finishReason: step === 5 ? "stop" : "tool_calls" });
      }
    } else if (k < 10 && alike) {
      // Large from the first step, and flat.
      for (let step = 0; step < 8; step += 1)
        s.model({ input: 30_000 + between(random, -300, 300), finishReason: "tool_calls" }).call(
          d.tools.read,
        );
    } else if (k < 20 && alike) {
      // Grows, but over too few steps to tell.
      for (let step = 0; step < 4; step += 1)
        s.model({ input: 3_000 + 6_000 * step, finishReason: "tool_calls" }).call(d.tools.heavy);
    } else {
      // Half of the runs read after each list, half list twice and read twice: what follows a call is not fixed.
      for (let step = 0; step < 8; step += 1)
        s.model({ input: 3_000 + between(random, -400, 400), finishReason: "tool_calls" }).call(
          (k % 2 ? step % 2 : (step >> 1) % 2) ? d.tools.read : d.tools.list,
        );
    }
    parts.rows.push(...s.rows);
  }
  return parts;
}

/**
 * Calls of one tool that report success while their result opens with an
 * error, and the agent goes on. `alike`: the same results, but the agent calls
 * the tool again at once (it saw the error), and failed calls whose result was
 * not captured.
 */
function hiddenErrorWindow(d: BenchDomain, anchor: number, seed: number, alike: boolean) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], steps: [] };
  for (let k = 0; k < 120; k += 1) {
    const s = benchSession(
      `${d.id}-hidden${alike ? "-alike" : ""}-${k}`,
      start + Math.floor(random() * (BENCH_DAYS * DAY - DAY)),
    ).call(d.tools.list, { result: "ok" });
    if (k < 25 && !alike) {
      s.call(d.tools.write, { result: k % 3 ? "error" : "denied" });
      parts.steps.push(s.lastId);
      s.call(d.tools.read, { result: "ok" });
    } else if (k < 25 && alike) {
      // Tried again at once: the agent saw the error.
      s.call(d.tools.write, { result: "error" }).call(d.tools.write, { result: "ok" });
    } else if (k < 35 && alike) {
      // A failed call says so itself.
      s.call(d.tools.write, { error: d.errors.validation });
    } else {
      s.call(d.tools.write, { result: "ok" }).call(d.tools.read, { result: "ok" });
    }
    parts.rows.push(...s.rows);
  }
  return parts;
}

/**
 * A tool that never works: every call of the step tool fails, in every
 * session that calls it. `alike`: it fails as often, but one call in four
 * works, so the tool does work.
 */
function neverWorksWindow(d: BenchDomain, anchor: number, seed: number, alike: boolean) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], steps: [] };
  for (let k = 0; k < 40; k += 1) {
    const s = benchSession(
      `${d.id}-never${alike ? "-alike" : ""}-${k}`,
      start + Math.floor(random() * (BENCH_DAYS * DAY - DAY)),
    )
      .call(d.tools.list)
      .call(d.tools.read);
    if (k < 24) {
      const works = alike && k % 4 === 0;
      s.call(d.tools.prep, works ? {} : { error: d.errors.validation });
      if (!works) parts.steps.push(s.lastId);
      s.call(d.tools.read);
    }
    parts.rows.push(...s.rows);
  }
  return parts;
}

/**
 * Runs cut at a time limit: most runs take seconds; twenty run until two
 * minutes while still working, then fail. `idle`: twenty runs end at two
 * minutes too, but their work was done in seconds and they sat idle until
 * closed, so no limit cut them. `answered`: twenty runs work until two
 * minutes too, but end on an answer, so no limit cut them.
 */
function timeLimitWindow(
  d: BenchDomain,
  anchor: number,
  seed: number,
  idle: boolean,
  answered = false,
) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], runs: [], steps: [] };
  const limitMs = 120_000;
  for (let k = 0; k < 300; k += 1) {
    const tag = idle ? "-idle" : answered ? "-answered" : "";
    const traceId = `${d.id}-run-limit${tag}-${k}`;
    const s = benchSession(
      `${d.id}-limit${tag}-${k}`,
      start + Math.floor((k / 300) * (BENCH_DAYS * DAY - DAY)),
    ).run(traceId);
    const long = k % 15 === 7;
    s.model({ finishReason: "tool_calls" }).call(d.tools.list);
    if (long && !idle) {
      const runStart = s.rows[0]!.at;
      while (s.now < runStart + limitMs - 12_000)
        s.model({ finishReason: "tool_calls" }).call(d.tools.heavy, { ms: 9_000 });
      parts.steps.push(s.lastId);
      s.wait(Math.max(0, runStart + limitMs - 300 - s.now));
      s.model(
        answered
          ? { finishReason: "stop", gapMs: 300 }
          : { output: 0, finishReason: "aborted", gapMs: 300 },
      );
      parts.rows.push(...s.rows);
      parts.runs!.push(runSummary(traceId, s.rows, !answered));
      continue;
    }
    s.model({ finishReason: "tool_calls" }).call(random() < 0.5 ? d.tools.read : d.tools.write);
    s.wait(between(random, 1_000, 15_000)).model({ finishReason: "stop" });
    parts.rows.push(...s.rows);
    const summary = runSummary(traceId, s.rows, long);
    parts.runs!.push(long ? { ...summary, durationMs: limitMs } : summary);
  }
  return parts;
}

/** How the planted runs of an empty-answer window end. */
export type EmptyEnding = "empty" | "visible" | "no_usage";

/**
 * Runs that end on an empty answer: every fifth run's last model call ends
 * with `stop` and 0 output tokens, or (every other one) with reasoning alone.
 * `visible`, the clean control: the same runs
 * answer with text. `no_usage`, a look-alike: their last call reports no
 * usage at all, which proves nothing. None is "ended without an answer": a
 * stop is not an aborted call. Each session is one run.
 */
function emptyAnswerWindow(d: BenchDomain, anchor: number, seed: number, ending: EmptyEnding) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], runs: [], steps: [] };
  for (let k = 0; k < 60; k += 1) {
    const traceId = `${d.id}-run-empty-${ending}-${k}`;
    const s = benchSession(
      `${d.id}-empty-${ending}-${k}`,
      start + Math.floor((k / 60) * (BENCH_DAYS * DAY - DAY)),
    ).run(traceId);
    s.model({ finishReason: "tool_calls" }).call(d.tools.list);
    s.model({ finishReason: "tool_calls" }).call(random() < 0.5 ? d.tools.read : d.tools.write);
    const planted = k % 5 === 2;
    if (planted) parts.steps.push(s.lastId);
    const reasoned = k % 2 === 0;
    const output =
      !planted || ending === "visible" ? 300 : ending === "no_usage" ? null : reasoned ? 120 : 0;
    s.model({
      finishReason: "stop",
      output,
      gapMs: between(random, 500, 4_000),
      // The clean runs reason too, and then answer.
      ...(reasoned && output !== null ? { reasoning: 120 } : {}),
    });
    parts.rows.push(...s.rows);
    parts.runs!.push(runSummary(traceId, s.rows, false));
  }
  return parts;
}

/** How the runs of a pending-tool window end. */
export type PendingEnding = "stopped" | "answered" | "failed" | "no_tools";

/**
 * Runs that stop before a tool they asked for (a step cap): every fifth run's
 * last model call asks for the write tool, and nothing starts after it. Every
 * other one of them was also cut at its output limit earlier, which must not
 * list the run twice. `answered`, the clean control: the same runs, whose tool
 * ran and that then answered. `failed`, a look-alike: the tool ran and failed,
 * and the run stopped on the failure, a failure of its own. `no_tools`, a
 * look-alike: the agent sends its model calls alone, so every run looks
 * pending. Each session is one run.
 */
function pendingToolWindow(d: BenchDomain, anchor: number, seed: number, ending: PendingEnding) {
  const random = seeded(seed);
  const any = () => [d.tools.list, d.tools.read, d.tools.write][between(random, 0, 2)]!;
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], runs: [], steps: [] };
  for (let k = 0; k < 60; k += 1) {
    const traceId = `${d.id}-run-pending-${ending}-${k}`;
    const s = benchSession(
      `${d.id}-pending-${ending}-${k}`,
      start + Math.floor((k / 60) * (BENCH_DAYS * DAY - DAY)),
    ).run(traceId);
    const planted = k % 5 === 2;
    const ask = k % 3 === 0 ? "tool-calls" : "tool_calls";
    s.model({ finishReason: ask });
    if (ending !== "no_tools") s.call(any());
    if (planted) parts.steps.push(s.lastId);
    if (planted && ending === "stopped" && k % 2 === 0) s.model({ finishReason: "length" });
    s.model({ finishReason: ask, gapMs: between(random, 500, 4_000) });
    const failed = planted && ending === "failed";
    if (failed) s.call(d.tools.write, { error: d.errors.validation });
    else if (ending !== "no_tools" && !(planted && ending === "stopped")) {
      s.call(any());
      s.model({ finishReason: "stop" });
    }
    parts.rows.push(...s.rows);
    parts.runs!.push(runSummary(traceId, s.rows, failed));
  }
  return parts;
}

/**
 * One tool's error, planted on one release (a canary on part of the runs) or
 * spread at random over every run. The error is the issue; the release is its
 * root cause.
 */
function errorReleaseWindow(d: BenchDomain, anchor: number, seed: number, atRandom: boolean) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], steps: [], runs: [] };
  for (let k = 0; k < 160; k += 1) {
    const tag = atRandom ? "random" : "release";
    const traceId = `${d.id}-error-${tag}-run-${k}`;
    const s = benchSession(
      `${d.id}-error-${tag}-${k}`,
      start + Math.floor(random() * (BENCH_DAYS * DAY - DAY)),
    ).run(traceId);
    const release = random() < 0.4 ? "v2" : "v1";
    const fails = atRandom ? random() < 0.15 : random() < (release === "v2" ? 0.4 : 0.01);
    s.call(d.tools.list);
    s.call(d.tools.write, fails ? { error: d.errors.validation } : {});
    if (fails) parts.steps.push(s.lastId);
    s.call(d.tools.read);
    parts.rows.push(...s.rows);
    parts.runs!.push(runSummary(traceId, s.rows, false, release));
  }
  return parts;
}

/** Sessions that end on one tool's failure, planted on one agent or spread at random. */
function endedSegmentWindow(d: BenchDomain, anchor: number, seed: number, atRandom: boolean) {
  const random = seeded(seed);
  const start = windowStart(anchor);
  const parts: ScenarioParts = { rows: [], steps: [] };
  for (let k = 0; k < 160; k += 1) {
    const segment = k % 2 ? "agent-b" : "agent-a";
    const s = benchSession(
      `${d.id}-ended-${atRandom ? "random" : "segment"}-${k}`,
      start + Math.floor(random() * (BENCH_DAYS * DAY - DAY)),
      segment,
    );
    const ends = atRandom ? random() < 0.15 : random() < (segment === "agent-b" ? 0.35 : 0.02);
    s.call(d.tools.list).call(d.tools.read);
    if (ends) {
      s.call(d.tools.write, { error: d.errors.validation });
      parts.steps.push(s.lastId);
    } else s.call(d.tools.write).call(d.tools.read);
    parts.rows.push(...s.rows);
  }
  return parts;
}

/** A window whose issue is scored for its root cause alone. */
function causeWindow(
  d: BenchDomain,
  id: string,
  parts: ScenarioParts,
  kind: ProblemKind,
  rootCause: string | null,
  subjectTool: string | null = d.tools.write,
  days: number = BENCH_DAYS,
): BenchWindow {
  return {
    id: `${d.id}/${id}`,
    domain: d.id,
    heldOut: d.heldOut,
    role: "cause",
    rows: parts.rows,
    ...(parts.runs ? { runs: parts.runs } : {}),
    windowMs: days * DAY,
    sessions: [],
    planted: { kind, subjectTool, steps: parts.steps, cause: null, rootCause },
  };
}

function scenario(
  d: BenchDomain,
  id: string,
  parts: ScenarioParts,
  planted: Omit<WindowTruth, "steps">,
  days: number = BENCH_DAYS,
): BenchWindow {
  return {
    id: `${d.id}/${id}`,
    domain: d.id,
    heldOut: d.heldOut,
    role: "scenario",
    rows: parts.rows,
    ...(parts.runs ? { runs: parts.runs } : {}),
    windowMs: days * DAY,
    sessions: [],
    planted: { ...planted, steps: parts.steps },
  };
}

function control(
  d: BenchDomain,
  id: string,
  parts: ScenarioParts,
  resembles: ProblemKind,
  days: number = BENCH_DAYS,
): BenchWindow {
  return {
    id: `${d.id}/${id}`,
    domain: d.id,
    heldOut: d.heldOut,
    role: "control",
    rows: parts.rows,
    ...(parts.runs ? { runs: parts.runs } : {}),
    windowMs: days * DAY,
    sessions: [],
    resembles,
  };
}

/** Every window of the bench, for every domain. */
export function buildBench(anchor: number = BENCH_ANCHOR): BenchWindow[] {
  const changeAt = Math.floor(anchor / DAY) * DAY - (CHANGE_WINDOW_DAYS - CHANGE_DAY) * DAY;
  return BENCH_DOMAINS.flatMap((d, index) => {
    const seed = 1_000 * (index + 1);
    return [
      sessionWindow(d, anchor, seed + 1),
      scenario(d, "recovery", recoveryWindow(d, anchor, seed + 2, false), {
        kind: "recovery_path",
        subjectTool: d.tools.write,
        cause: d.tools.prep,
      }),
      control(d, "recovery-alike", recoveryWindow(d, anchor, seed + 3, true), "recovery_path"),
      scenario(d, "segment", segmentWindow(d, anchor, seed + 4, false), {
        kind: "segment_outlier",
        subjectTool: d.tools.write,
        cause: "agent-b",
      }),
      control(d, "segment-alike", segmentWindow(d, anchor, seed + 5, true), "segment_outlier"),
      scenario(
        d,
        "change",
        changeWindow(d, anchor, seed + 6, false),
        {
          kind: "change_point",
          subjectTool: d.tools.read,
          cause: String(changeAt),
          rootCause: null,
        },
        CHANGE_WINDOW_DAYS,
      ),
      // The change's release, scored for the root cause alone: the change itself is scored above.
      causeWindow(
        d,
        "change-release",
        changeWindow(d, anchor, seed + 23, false, CHANGE_DAY),
        "change_point",
        "release:v2",
        d.tools.read,
        CHANGE_WINDOW_DAYS,
      ),
      // A release days before the change is not what changed.
      causeWindow(
        d,
        "change-early-release",
        changeWindow(d, anchor, seed + 24, false, CHANGE_DAY - 4),
        "change_point",
        null,
        d.tools.read,
        CHANGE_WINDOW_DAYS,
      ),
      control(
        d,
        "change-alike",
        changeWindow(d, anchor, seed + 7, true),
        "change_point",
        CHANGE_WINDOW_DAYS,
      ),
      // Read with waiting and delegating tools left out: an ordinary tool that got slower is still a change.
      {
        ...scenario(
          d,
          "slower",
          slowerWindow(d, anchor, seed + 30, "plain"),
          { kind: "change_point", subjectTool: d.tools.read, cause: String(changeAt) },
          CHANGE_WINDOW_DAYS,
        ),
        waits: true,
      },
      // A sub-agent's work that got longer, and a person who answers later, are not a tool that got slower.
      {
        ...control(
          d,
          "slower-delegate",
          slowerWindow(d, anchor, seed + 31, "delegate"),
          "change_point",
          CHANGE_WINDOW_DAYS,
        ),
        waits: true,
      },
      {
        ...control(
          d,
          "slower-wait",
          slowerWindow(d, anchor, seed + 32, "wait"),
          "change_point",
          CHANGE_WINDOW_DAYS,
        ),
        waits: true,
      },
      scenario(d, "no-answer-driven", noAnswerWindow(d, anchor, seed + 8, "driven"), {
        kind: "run_no_answer",
        subjectTool: null,
        cause: d.tools.heavy,
      }),
      scenario(d, "no-answer-random", noAnswerWindow(d, anchor, seed + 9, "random"), {
        kind: "run_no_answer",
        subjectTool: null,
        cause: null,
      }),
      control(d, "no-answer-clean", noAnswerWindow(d, anchor, seed + 10, "clean"), "run_no_answer"),
      // One task on two models: the cheaper one is named only where its runs are the same work and end no worse.
      scenario(d, "route", modelRouteWindow(d, anchor, seed + 42, "same"), {
        kind: "costlier_model",
        subjectTool: null,
        cause: ROUTE_MODELS.cheap,
      }),
      control(d, "route-worse", modelRouteWindow(d, anchor, seed + 43, "worse"), "costlier_model"),
      control(
        d,
        "route-harder",
        modelRouteWindow(d, anchor, seed + 44, "harder"),
        "costlier_model",
      ),
      control(d, "route-few", modelRouteWindow(d, anchor, seed + 45, "few"), "costlier_model"),
      control(
        d,
        "route-switch",
        modelRouteWindow(d, anchor, seed + 46, "switch"),
        "costlier_model",
      ),
      control(
        d,
        "route-smaller",
        modelRouteWindow(d, anchor, seed + 47, "smaller"),
        "costlier_model",
      ),
      // A model call before one fixed call. The cause is said only where the call is one agent's whole work and its
      // arguments are the same; not where the model still chooses the runs, or sends new arguments.
      scenario(d, "fixed-scoped", fixedCallWindow(d, anchor, seed + 41, "scoped"), {
        kind: "fixed_call",
        subjectTool: d.tools.upload,
        cause: "fixed_decision",
      }),
      scenario(d, "fixed-same", fixedCallWindow(d, anchor, seed + 35, "same"), {
        kind: "fixed_call",
        subjectTool: d.tools.upload,
        cause: null,
      }),
      scenario(d, "fixed-varied", fixedCallWindow(d, anchor, seed + 36, "varied"), {
        kind: "fixed_call",
        subjectTool: d.tools.upload,
        cause: null,
      }),
      control(
        d,
        "fixed-many-tools",
        fixedCallWindow(d, anchor, seed + 37, "many-tools"),
        "fixed_call",
      ),
      control(d, "fixed-general", fixedCallWindow(d, anchor, seed + 38, "general"), "fixed_call"),
      // Two calls that always run one after the other, through one model call.
      scenario(d, "chained", chainedWindow(d, anchor, seed + 39, false), {
        kind: "chained_calls",
        subjectTool: d.tools.prep,
        cause: d.tools.write,
      }),
      control(d, "chained-alike", chainedWindow(d, anchor, seed + 40, true), "chained_calls"),
      // Cut because one tool takes the time: the cause is time, and no number of calls or tool sets the runs apart.
      causeWindow(
        d,
        "no-answer-timed",
        timedNoAnswerWindow(d, anchor, seed + 33, "timed"),
        "run_no_answer",
        "tool_time",
        null,
      ),
      // The same slow runs, cut no more often than the others: time is not the cause.
      causeWindow(
        d,
        "no-answer-timed-random",
        timedNoAnswerWindow(d, anchor, seed + 34, "random"),
        "run_no_answer",
        null,
        null,
      ),
      scenario(d, "truncation", truncationWindow(d, anchor, seed + 11, false), {
        kind: "answer_truncated",
        subjectTool: null,
        cause: String(OUTPUT_LIMIT),
        rootCause: `model:${SMALL_MODEL}`,
      }),
      scenario(d, "truncation-random", truncationWindow(d, anchor, seed + 17, false, true), {
        kind: "answer_truncated",
        subjectTool: null,
        cause: String(OUTPUT_LIMIT),
        rootCause: null,
      }),
      control(
        d,
        "truncation-alike",
        truncationWindow(d, anchor, seed + 12, true),
        "answer_truncated",
      ),
      scenario(d, "growth", growthWindow(d, anchor, seed + 13, false), {
        kind: "context_growth",
        subjectTool: null,
        cause: d.tools.heavy,
        rootCause: `tool:${d.tools.heavy}`,
      }),
      scenario(d, "growth-random", growthWindow(d, anchor, seed + 18, false, true), {
        kind: "context_growth",
        subjectTool: null,
        // The tool called most while the runs grow is still told; it is not named as the cause.
        cause: d.tools.read,
        rootCause: null,
      }),
      control(d, "growth-alike", growthWindow(d, anchor, seed + 14, true), "context_growth"),
      scenario(d, "hidden-error", hiddenErrorWindow(d, anchor, seed + 15, false), {
        kind: "hidden_error",
        subjectTool: d.tools.write,
        cause: d.tools.write,
      }),
      control(
        d,
        "hidden-error-alike",
        hiddenErrorWindow(d, anchor, seed + 16, true),
        "hidden_error",
      ),
      causeWindow(
        d,
        "error-release",
        errorReleaseWindow(d, anchor, seed + 19, false),
        "error_group",
        "release:v2",
      ),
      causeWindow(
        d,
        "error-random",
        errorReleaseWindow(d, anchor, seed + 20, true),
        "error_group",
        null,
      ),
      causeWindow(
        d,
        "ended-segment",
        endedSegmentWindow(d, anchor, seed + 21, false),
        "ended_on_failure",
        "segment:agent-b",
      ),
      causeWindow(
        d,
        "ended-random",
        endedSegmentWindow(d, anchor, seed + 22, true),
        "ended_on_failure",
        null,
      ),
      // Read with more shown (`sessionIssues`): a tool that never works, and runs cut at a time limit.
      {
        ...scenario(d, "never-works", neverWorksWindow(d, anchor, seed + 50, false), {
          kind: "never_works",
          subjectTool: d.tools.prep,
          cause: null,
        }),
        coverage: true,
      },
      {
        ...control(
          d,
          "never-works-alike",
          neverWorksWindow(d, anchor, seed + 51, true),
          "never_works",
        ),
        coverage: true,
      },
      {
        ...scenario(d, "time-limit", timeLimitWindow(d, anchor, seed + 52, false), {
          kind: "time_limit_cut",
          subjectTool: null,
          cause: null,
        }),
        coverage: true,
      },
      {
        ...control(
          d,
          "time-limit-idle",
          timeLimitWindow(d, anchor, seed + 53, true),
          "time_limit_cut",
        ),
        coverage: true,
      },
      {
        ...control(
          d,
          "time-limit-answered",
          timeLimitWindow(d, anchor, seed + 54, false, true),
          "time_limit_cut",
        ),
        coverage: true,
      },
      // Runs that end OK and give nothing: an empty answer, and a tool asked for that never started.
      {
        ...scenario(d, "empty-answer", emptyAnswerWindow(d, anchor, seed + 55, "empty"), {
          kind: "empty_answer",
          subjectTool: null,
          cause: null,
        }),
        coverage: true,
      },
      ...(["visible", "no_usage"] as const).map((ending, i) => ({
        ...control(
          d,
          ending === "visible" ? "empty-answer-clean" : "empty-answer-no-usage",
          emptyAnswerWindow(d, anchor, seed + 56 + i, ending),
          "empty_answer",
        ),
        coverage: true,
      })),
      {
        ...scenario(d, "tool-pending", pendingToolWindow(d, anchor, seed + 58, "stopped"), {
          kind: "tool_pending",
          subjectTool: null,
          cause: null,
        }),
        coverage: true,
      },
      ...(["answered", "failed", "no_tools"] as const).map((ending, i) => ({
        ...control(
          d,
          `tool-pending-${ending.replace("_", "-")}`,
          pendingToolWindow(d, anchor, seed + 59 + i, ending),
          "tool_pending",
        ),
        coverage: true,
      })),
    ];
  });
}
