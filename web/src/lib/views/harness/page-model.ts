import { wilsonInterval } from "@/lib/readings/stats";
import { experimentHref, turnHref } from "@/lib/views/evals/paths";
import { type DiffRow, diffLines } from "@/lib/views/prompt-edits/domain/edit";
import { changedCases, comparedCases, contributionOf, type Share } from "./contribution";
import { harnessRunHref } from "./paths";
import { playbookSection } from "./playbook";
import type { HarnessArmResultRow, HarnessCandidateRow, HarnessRunRow } from "./schema";
import type { ShipState } from "./ship";
import type { LiveTrack, Tally } from "./track";
import type {
  ArmName,
  CandidateKind,
  EvaluatorKind,
  HarnessMethodId,
  MethodProgress,
  PlaybookItem,
  StandInFacts,
} from "./types";

/** What the Harness pages show, in plain data and words. Pure. */

export type StateTone = "neutral" | "success" | "warning" | "danger" | "info";
export type RunState = { label: string; tone: StateTone; open: boolean };

export type RunListRow = {
  id: string;
  href: string;
  /** What it improves: the prompt, or the agent when its prompt is only in its code. */
  name: string;
  methods: string;
  state: RunState;
  createdAt: string;
  testCases: number | null;
};

export type CaseLink = { id: string; href: string; ask: string };

export type ArmView = {
  arm: ArmName;
  title: string;
  /** What the agent ran with. */
  what: string;
  state: "scored" | "running" | "missing" | "failed";
  /** Why there is no score. */
  message: string | null;
  passed: number;
  /** The cases in the rate: the ones that could be scored. */
  scored: number;
  invalid: number;
  passRate: number | null;
  interval: { low: number; high: number } | null;
  costUsd: number | null;
  latencyMs: number | null;
  /** Against the baseline, on the same cases. Null for the baseline and for an unreliable run. */
  verdict: { kind: Separation; text: string } | null;
  better: CaseLink[];
  worse: CaseLink[];
  /** The eval run with each answer, when the project's own agent ran. */
  evalRunHref: string | null;
};

/** The score of one arm against another: `close` is not a tie, it is "this test cannot tell". */
export type Separation = "better" | "worse" | "close";

export type RunPageModel = {
  id: string;
  name: string;
  state: RunState;
  methods: string;
  createdAt: string;
  finishedAt: string | null;
  spendUsd: number;
  cases: { train: number; validation: number; test: number } | null;
  /** Why the run ended as it did, and what a reader must know. */
  outcome: { tone: "info" | "warning" | "danger"; title: string; text: string } | null;
  notes: string[];
  progress: Array<{ method: string; phase: string; steps: number; message: string | null }>;
  /** Null: no arm started. */
  arms: ArmView[] | null;
  /** The candidates against each other, in words. */
  comparison: string | null;
  /** The part of the gain that each candidate brings. Null: no arm started. */
  gain: GainView | null;
  evaluator: EvaluatorKind | null;
  standIn: StandInView | null;
  /** What it shipped, on live traffic. Null: nothing went live. */
  live: LiveView | null;
  prompt: { summary: string; diff: DiffRow[]; ship: ShipView } | null;
  /** `markdown`: the section that goes at the end of the system prompt. */
  playbook: { summary: string; items: PlaybookItem[]; markdown: string; ship: ShipView } | null;
};

/** The same numbers as `get_harness_run`, or the reason why there are none. */
export type GainView =
  | {
      state: "shares";
      /** The cases with a result in all four arms. */
      cases: number;
      rows: Array<{ kind: CandidateKind; name: string } & Share>;
      /** What the playbook adds when the new prompt is there. A share alone can hide that it is nothing. */
      onTop: string | null;
    }
  | { state: "none"; reason: string };

export type LiveRow = {
  id: string;
  name: string;
  before: LiveRate;
  after: LiveRate;
};
/** `runs` is null for a rate of the eval. */
export type LiveRate = { rate: number | null; runs: number | null };
export type LiveView = {
  /** Null: the scores could not be read. */
  shippedAt: string | null;
  what: string | null;
  tone: StateTone;
  message: string;
  /** The prediction and, when there is enough data, the measure and each scorer in it. */
  rows: LiveRow[];
};

export type ShipView = {
  candidateId: string;
  kind: CandidateKind;
  state: ShipState["state"];
  canShip: boolean;
  reason: string | null;
  /** Null: it never went live. */
  version: number | null;
  shippedAt: string | null;
  /** When a playbook stopped being live. */
  endedAt: string | null;
};

export type StandInView = {
  /** Null: nobody could measure it. */
  fidelity: { matched: number; total: number } | null;
  madeUpShare: number | null;
  models: string[];
  warnings: string[];
};

const METHOD_NAMES: Record<HarnessMethodId, string> = { gepa: "GEPA", ace: "ACE" };

const ARMS: ReadonlyArray<{
  arm: ArmName;
  title: string;
  what: string;
  needs: readonly HarnessMethodId[];
}> = [
  { arm: "baseline", title: "Baseline", what: "The prompt as it is", needs: [] },
  { arm: "prompt", title: "Prompt", what: "The new prompt from GEPA", needs: ["gepa"] },
  { arm: "playbook", title: "Playbook", what: "The lessons from ACE", needs: ["ace"] },
  { arm: "both", title: "Both", what: "The new prompt and the lessons", needs: ["gepa", "ace"] },
];

const PHASES: Record<MethodProgress["phase"] | "waiting", string> = {
  waiting: "Waiting",
  training: "Learning",
  done: "Done",
  failed: "Failed",
};

export function runListRow(run: HarnessRunRow): RunListRow {
  return {
    id: run.id,
    href: harnessRunHref(run.projectId, run.id),
    name: runName(run),
    methods: methodsText(run.methods),
    state: runState(run),
    createdAt: run.createdAt.toISOString(),
    testCases: run.split?.test.length ?? null,
  };
}

export function runPageModel(input: {
  run: HarnessRunRow;
  candidates: readonly HarnessCandidateRow[];
  /** The text of each prompt candidate, by the id of its version. */
  texts: ReadonlyMap<string, string>;
  arms: readonly HarnessArmResultRow[];
  /** What the person asked in each test case, when the project keeps captured text. */
  asks: ReadonlyMap<string, string>;
  /** Where each candidate is on its way to the agent, by its id. */
  ships: ReadonlyMap<string, ShipState>;
  track: LiveTrack | "unavailable" | null;
}): RunPageModel {
  const { run, candidates, texts, arms, asks, ships, track } = input;
  const unreliable = run.outcomeCode === "unreliable";
  const caseLink = (id: string): CaseLink => ({
    id,
    href: turnHref(run.projectId, id),
    ask: asks.get(id) ?? `Turn ${id.slice(0, 8)}`,
  });
  const gepa = candidates.find(({ kind }) => kind === "prompt");
  const text = gepa?.promptVersionId ? texts.get(gepa.promptVersionId) : undefined;
  const ace = candidates.find(({ kind }) => kind === "playbook");
  return {
    id: run.id,
    name: runName(run),
    state: runState(run),
    methods: methodsText(run.methods),
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
    spendUsd: run.spendUsd,
    cases: run.split && {
      train: run.split.train.length,
      validation: run.split.validation.length,
      test: run.split.test.length,
    },
    outcome: outcomeOf(run),
    notes: run.notes,
    progress: run.methods.map((method) => {
      const { phase = "waiting" as const, steps = 0, message = null } = run.progress[method] ?? {};
      return { method: METHOD_NAMES[method], phase: PHASES[phase], steps, message };
    }),
    arms:
      arms.length === 0
        ? null
        : ARMS.map((shown) => armView(shown, { run, arms, unreliable, caseLink })),
    comparison: unreliable ? null : comparisonOf(arms),
    gain: arms.length === 0 ? null : gainOf(run, arms, unreliable),
    evaluator: run.evaluator,
    standIn: standInOf(arms),
    live: track && liveView(track),
    prompt:
      gepa && text !== undefined
        ? {
            summary: gepa.summary,
            diff: diffLines(run.baseText, text),
            ship: shipView(gepa, ships),
          }
        : null,
    playbook: ace?.playbook
      ? {
          summary: ace.summary,
          items: ace.playbook.items,
          markdown: playbookSection(ace.playbook) ?? "",
          ship: shipView(ace, ships),
        }
      : null,
  };
}

const VERDICT_TONES: Record<LiveTrack["verdict"], StateTone> = {
  better: "success",
  worse: "danger",
  not_enough_data: "neutral",
};

function liveView(track: LiveTrack | "unavailable"): LiveView {
  if (track === "unavailable") {
    return {
      shippedAt: null,
      what: null,
      tone: "warning",
      message: "The live scores could not be read. Load the page again.",
      rows: [],
    };
  }
  const { predicted, measured, scorers, verdict } = track;
  const predictedRate = (rate: number | null): LiveRate => ({ rate, runs: null });
  const live = ({ passRate, runs }: Tally): LiveRate => ({ rate: passRate, runs });
  return {
    tone: VERDICT_TONES[verdict],
    shippedAt: track.shippedAt.toISOString(),
    what: ARMS.find(({ arm }) => arm === track.arm)?.what ?? null,
    message: track.message,
    rows: [
      {
        id: "predicted",
        name: "Predicted by the eval",
        before: predictedRate(predicted.before),
        after: predictedRate(predicted.after),
      },
      ...(measured
        ? [
            {
              id: "measured",
              name: "Measured on live traffic",
              before: live(measured.before),
              after: live(measured.after),
            },
            // One scorer alone is the measure itself.
            ...(scorers.length > 1 ? scorers : []).map(({ id, name, before, after }) => ({
              id,
              name: `Scorer: ${name}`,
              before: live(before),
              after: live(after),
            })),
          ]
        : []),
    ],
  };
}

function shipView(
  { id, kind }: HarnessCandidateRow,
  ships: ReadonlyMap<string, ShipState>,
): ShipView {
  const ship = ships.get(id);
  return {
    candidateId: id,
    kind,
    state: ship?.state ?? "closed",
    canShip: ship?.canShip ?? false,
    reason: ship?.reason ?? null,
    version: ship?.shipment?.version ?? null,
    shippedAt: ship?.shipment?.shippedAt.toISOString() ?? null,
    endedAt: ship?.shipment?.endedAt?.toISOString() ?? null,
  };
}

function runName({ promptName }: HarnessRunRow): string {
  return promptName ?? "Agent (prompt in its code)";
}

function methodsText(methods: readonly HarnessMethodId[]): string {
  return methods.map((method) => METHOD_NAMES[method]).join(" and ");
}

function runState({ status, outcomeCode }: HarnessRunRow): RunState {
  const ended = (label: string, tone: StateTone) => ({ label, tone, open: false });
  if (status === "queued") return { label: "Waiting", tone: "neutral", open: true };
  if (status === "training") return { label: "Learning", tone: "info", open: true };
  if (status === "scoring") return { label: "Scoring", tone: "info", open: true };
  if (status === "refused") return ended("Stopped", "warning");
  if (status === "failed") return ended("Failed", "danger");
  if (outcomeCode === "no_candidate") return ended("Done, nothing better found", "neutral");
  if (outcomeCode === "unreliable") return ended("Done, not reliable", "warning");
  return ended("Done", "success");
}

function outcomeOf({ status, outcomeCode, outcomeMessage }: HarnessRunRow) {
  if (!outcomeMessage) return null;
  if (status === "failed") {
    return { tone: "danger" as const, title: "The run failed", text: outcomeMessage };
  }
  if (status === "refused") {
    return { tone: "warning" as const, title: "The run stopped", text: outcomeMessage };
  }
  return outcomeCode === "unreliable"
    ? { tone: "warning" as const, title: "The scores are not reliable", text: outcomeMessage }
    : { tone: "info" as const, title: "No candidate", text: outcomeMessage };
}

function armView(
  { arm, title, what, needs }: (typeof ARMS)[number],
  context: {
    run: HarnessRunRow;
    arms: readonly HarnessArmResultRow[];
    unreliable: boolean;
    caseLink: (id: string) => CaseLink;
  },
): ArmView {
  const { run, arms, unreliable, caseLink } = context;
  const row = arms.find((one) => one.arm === arm);
  const base = { arm, title, what };
  if (row?.status !== "completed") {
    return {
      ...base,
      state: !row ? "missing" : row.status === "pending" ? "running" : "failed",
      message: row ? row.message : missingText(run, needs, arms),
      passed: 0,
      scored: 0,
      invalid: 0,
      passRate: null,
      interval: null,
      costUsd: null,
      latencyMs: null,
      verdict: null,
      better: [],
      worse: [],
      evalRunHref: null,
    };
  }
  const passed = row.passed ?? 0;
  const scored = passed + (row.failed ?? 0);
  const changed = arm === "baseline" ? null : changedCases(arms, arm);
  return {
    ...base,
    state: "scored",
    message: null,
    passed,
    scored,
    invalid: row.invalid ?? 0,
    passRate: row.passRate,
    interval: wilsonInterval(passed, scored),
    costUsd: row.costUsd,
    latencyMs: row.latencyMs,
    verdict: changed && !unreliable ? verdictOf(changed.better.length, changed.worse.length) : null,
    better: (changed?.better ?? []).map(caseLink),
    worse: (changed?.worse ?? []).map(caseLink),
    evalRunHref:
      row.ref && "experimentId" in row.ref
        ? experimentHref(run.projectId, row.ref.experimentId)
        : null,
  };
}

/** Why an arm of a run that has arms is not there. */
function missingText(
  run: HarnessRunRow,
  needs: readonly HarnessMethodId[],
  arms: readonly HarnessArmResultRow[],
): string {
  const has = (method: HarnessMethodId) =>
    arms.some(({ arm }) => arm === (method === "gepa" ? "prompt" : "playbook"));
  const missing = needs.filter((method) => !has(method));
  return missing
    .map((method) =>
      run.methods.includes(method)
        ? `${METHOD_NAMES[method]} gave no candidate.`
        : `${METHOD_NAMES[method]} was not in this run.`,
    )
    .join(" ");
}

/** Below this, a difference is more than chance: the usual 5%. */
const CHANCE = 0.05;

/**
 * Whether two arms on the same cases can be told apart. Only the cases with another result count:
 * the exact sign test over them. It says `close` for a few changed cases, where an interval drawn
 * again from the same few cases would look sure.
 */
export function separation(better: number, worse: number): Separation {
  const changed = better + worse;
  if (changed === 0 || better === worse) return "close";
  let ways = 1;
  let tail = 0;
  for (let count = 0; count <= Math.min(better, worse); count += 1) {
    tail += ways / 2 ** changed;
    ways = (ways * (changed - count)) / (count + 1);
  }
  if (2 * tail >= CHANCE) return "close";
  return better > worse ? "better" : "worse";
}

function verdictOf(better: number, worse: number): { kind: Separation; text: string } {
  const kind = separation(better, worse);
  if (better + worse === 0) return { kind, text: "No case has another result than the baseline." };
  const counts = `${cases(better)} improved and ${worse} regressed`;
  if (kind === "better") return { kind, text: `Better than the baseline: ${counts}.` };
  if (kind === "worse") return { kind, text: `Worse than the baseline: ${counts}.` };
  return {
    kind,
    text: `Too close to the baseline to separate: ${counts}. Chance alone can do that.`,
  };
}

/** The candidates against each other. Null: fewer than two have a score. */
function comparisonOf(arms: readonly HarnessArmResultRow[]): string | null {
  const scored = ARMS.filter(
    ({ arm }) => arm !== "baseline" && arms.some((row) => row.arm === arm && row.caseResults),
  );
  const pairs = scored.flatMap((one, at) =>
    scored.slice(at + 1).flatMap((other) => {
      const changed = comparedCases(arms, other.arm, one.arm);
      if (!changed) return [];
      const kind = separation(changed.better.length, changed.worse.length);
      return [{ one: one.title, other: other.title, kind }];
    }),
  );
  if (pairs.length === 0) return null;
  const close = pairs.filter(({ kind }) => kind === "close");
  if (close.length === pairs.length) {
    const names = listOf(scored.map(({ title }) => title));
    return `${names} are too close to separate from each other: these cases do not show which one is best.`;
  }
  return pairs
    .map(({ one, other, kind }) =>
      kind === "close"
        ? `${one} and ${other} are too close to separate.`
        : kind === "better"
          ? `${one} is better than ${other}.`
          : `${other} is better than ${one}.`,
    )
    .join(" ");
}

function gainOf(
  run: HarnessRunRow,
  arms: readonly HarnessArmResultRow[],
  unreliable: boolean,
): GainView {
  const none = (why: string): GainView => ({ state: "none", reason: `No share: ${why}` });
  if (unreliable) return none("the scores of this run are not reliable.");
  const unscored = ARMS.flatMap(({ arm, title, needs }) => {
    const row = arms.find((one) => one.arm === arm);
    return row?.status === "completed" ? [] : [{ title, needs, row }];
  });
  if (unscored.length > 0) {
    const needsAll = "a share needs the score of all four arms.";
    const missing = missingText(run, ["gepa", "ace"], arms);
    if (missing) return none(`${needsAll} ${missing}`);
    if (unscored.some(({ row }) => row?.status === "pending")) {
      return none(`${needsAll} The scoring goes on.`);
    }
    return none(`${needsAll} ${listOf(unscored.map(({ title }) => title))} could not be scored.`);
  }
  const contribution = contributionOf(arms, run.seed);
  if (!contribution) return none("no test case has a result in all four arms.");
  return {
    state: "shares",
    cases: contribution.cases,
    rows: [
      { kind: "prompt", name: "Prompt from GEPA", ...contribution.prompt },
      { kind: "playbook", name: "Playbook from ACE", ...contribution.playbook },
    ],
    onTop: onTopText(comparedCases(arms, "prompt", "both")),
  };
}

function onTopText(changed: ReturnType<typeof comparedCases>): string | null {
  if (!changed) return null;
  const [better, worse] = [changed.better.length, changed.worse.length];
  if (better + worse === 0) {
    return "With the new prompt in place, the playbook adds nothing: no case has another result.";
  }
  const counts = `${cases(better)} improved and ${worse} regressed`;
  const kind = separation(better, worse);
  if (kind === "better")
    return `With the new prompt in place, the playbook still helps: ${counts}.`;
  if (kind === "worse") return `With the new prompt in place, the playbook does harm: ${counts}.`;
  return `With the new prompt in place, this test does not show that the playbook adds anything: ${counts}. Chance alone can do that.`;
}

function standInOf(arms: readonly HarnessArmResultRow[]): StandInView | null {
  const facts = arms.flatMap(({ standIn }) => standIn ?? []);
  // The baseline measures the fidelity, and a run copies it to each arm.
  const baseline = arms.find(({ arm }) => arm === "baseline")?.standIn ?? facts[0];
  if (!baseline) return null;
  const all = (pick: (one: StandInFacts) => string[]) => [...new Set(facts.flatMap(pick))];
  const replaced = all((one) => one.replacedModels);
  return {
    fidelity: baseline.fidelity,
    madeUpShare: baseline.madeUpShare,
    models: all(({ models }) => models),
    warnings: [
      ...(baseline.promptRecorded
        ? []
        : ["The traces have no system prompt, so the stand-in agent ran without the real one."]),
      ...(replaced.length > 0
        ? [`Ratel could not run ${listOf(replaced)}, so another model took its place.`]
        : []),
      ...all(({ notes }) => notes),
    ],
  };
}

function cases(count: number): string {
  return count === 1 ? "1 case" : `${count} cases`;
}

function listOf(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
