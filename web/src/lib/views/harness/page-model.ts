import { fmtCost } from "@/lib/platform/format";
import { wilsonInterval } from "@/lib/readings/stats";
import { formatPercent } from "@/lib/synthesis/traces/v2/format";
import { experimentHref, turnHref } from "@/lib/views/evals/paths";
import { type DiffRow, diffLines } from "@/lib/views/prompt-edits/domain/edit";
import type { ArmAnswers } from "./arm-answers";
import { changedCases } from "./changed-cases";
import { costWarning } from "./cost-change";
import { harnessRunHref } from "./paths";
import { COST_WARNING, LOOKS, MAX_CANDIDATES, MAX_TRAINING_ANSWERS } from "./plan";
import { playbookSection } from "./playbook";
import { proofOf, type RunProof, rulesOf } from "./proof";
import type { AgentAnswers } from "./queries";
import { partOfRun } from "./run-part";
import type { HarnessArmResultRow, HarnessCandidateRow, HarnessRunRow, LiveHow } from "./schema";
import { neededToProve, type Separation, separation } from "./separation";
import type { ShipState } from "./ship";
import type { LiveTrack, Tally } from "./track";
import type {
  ArmName,
  CandidateKind,
  EvaluatorKind,
  HarnessMethodId,
  MethodProgress,
  Playbook,
  PlaybookItem,
  StandInFacts,
} from "./types";
import { isUntested, nextTest, type OwnAgent, UNTESTED, untestedTitle } from "./untested";
import { lessonChanges, promptChanges, type TextChanges } from "./what-changed";

/** What the Harness pages show, in plain data and words. Pure. */

export type StateTone = "neutral" | "success" | "warning" | "danger" | "info";
export type RunState = { label: string; tone: StateTone; open: boolean };

export type RunListRow = {
  id: string;
  href: string;
  /** What it improves: the prompt by its name, or the playbook. */
  name: string;
  method: string;
  /** The part of the agent that it improves. Null: the run did not choose its method yet. */
  part: CandidateKind | null;
  state: RunState;
  createdAt: string;
  testCases: number | null;
};

/** One fact of how the part was trained, in plain words. */
export type TrainingFact = { id: string; label: string; text: string };

export type ArmView = {
  arm: ArmName;
  title: string;
  /** What the agent ran with. */
  what: string;
  state: "scored" | "running" | "failed";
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
  /** How much more one answer costs than one of the baseline: 0.1 is 10% more. Null: not known. */
  costChange: number | null;
  /** The eval runs with each answer, when the project's own agent ran: one for each look of the test. */
  evalRunHrefs: string[];
};

/** What the candidate gained in the test, against the agent as it is. */
export type GainView = {
  /** `unreliable`: the numbers are no result, so nothing says which one is better. */
  kind: Separation | "unreliable";
  /** The result in words, for a reader who sees only this. */
  title: string;
  /** The difference in points, with whether the test proves it. */
  headline: string;
  /** What proves it, or what is missing. */
  text: string;
  /** The live versions that both arms had, so what the gain is on top of. */
  against: string;
  labels: { before: string; after: string };
  /** What an answer costs now, against before. Null: not known. */
  cost: { text: string; isMuchMore: boolean } | null;
  before: ArmView;
  after: ArmView;
};

/** `share`: how far it is, 0 to 1. Null: nothing says it. */
export type RunNow = { title: string; text: string; share: number | null };

export type RunPageModel = {
  id: string;
  name: string;
  /** Null: an older run that did not start. */
  part: CandidateKind | null;
  state: RunState;
  method: string;
  createdAt: string;
  finishedAt: string | null;
  spendUsd: number;
  /** The answers that the run asked the agent for: the most of its cost. */
  agentAnswers: AgentAnswers;
  cases: { train: number; validation: number; test: number } | null;
  /** Why the run ended as it did, and what a reader must know. */
  outcome: { tone: "info" | "warning" | "danger"; title: string; text: string } | null;
  /** What a person can do when Ratel could not test the text. Null: it could, or the run goes on. */
  nextTest: { ready: boolean; text: string } | null;
  notes: string[];
  /** Null: the run did not choose its method yet. */
  progress: { method: string; phase: string; steps: number; message: string | null } | null;
  /** What an open run does now. Null: it ended. */
  now: RunNow | null;
  /** The candidates that the method made and scored. Null: it did not start. */
  tried: number | null;
  /** Null: no arm started. */
  arms: ArmView[] | null;
  /** Null: the two arms have no score yet. */
  gain: GainView | null;
  /** Each test case with both answers and both verdicts. Null: the two arms have no score yet. */
  proof: RunProof | null;
  /** How the part was trained. Only what the run knows. */
  training: TrainingFact[];
  evaluator: EvaluatorKind | null;
  standIn: StandInView | null;
  /** What it shipped, on live traffic. Null: nothing went live. */
  live: LiveView | null;
  /** `inCatalog` false: Ratel cannot publish it, so a person copies the text. */
  prompt: {
    text: string;
    /** The prompt that the run started from. Empty: Ratel does not know it. */
    old: string;
    changes: TextChanges;
    diff: DiffRow[];
    inCatalog: boolean;
    ship: ShipView;
  } | null;
  /** `markdown`: the section that goes at the end of the system prompt. */
  playbook: {
    items: PlaybookItem[];
    markdown: string;
    /** The live playbook when the run started. Null: there was none. */
    old: { items: PlaybookItem[]; markdown: string } | null;
    changes: TextChanges;
    diff: DiffRow[];
    ship: ShipView;
  } | null;
};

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
  liveAt: string | null;
  what: string | null;
  verdict: LiveTrack["verdict"] | null;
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
  canMark: boolean;
  reason: string | null;
  /** The part that changed after the run started, so the scores are about an older agent. */
  changed: CandidateKind | null;
  /** Null: it never went live. */
  version: number | null;
  shippedAt: string | null;
  /** When a playbook stopped being live. */
  endedAt: string | null;
  /** The newest time that it was live, shipped or copied. Null: Ratel saw none. */
  live: {
    how: LiveHow;
    /** "close": the traces have it with small edits. */
    match: "exact" | "close" | null;
    since: string;
    until: string | null;
  } | null;
};

export type StandInView = {
  /** How far to trust the scores, in words. */
  summary: string;
  /** Null: nobody could measure it. */
  fidelity: { matched: number; total: number } | null;
  madeUpShare: number | null;
  models: string[];
  /** The cases that were scored on one step of a long task. Null: none was. */
  oneStep: { cases: number; of: number; text: string } | null;
  warnings: string[];
};

const METHOD_NAMES: Record<HarnessMethodId, string> = { gepa: "GEPA", ace: "ACE" };

const ARMS: Record<ArmName, { title: string; what: string }> = {
  baseline: { title: "Agent as it is", what: "The agent as it is" },
  prompt: { title: "New prompt", what: "The new prompt from GEPA" },
  playbook: { title: "With the playbook", what: "The lessons from ACE" },
};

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
    method: methodText(run),
    part: partOfRun(run),
    state: runState(run),
    createdAt: run.createdAt.toISOString(),
    testCases: run.split?.test.length ?? null,
  };
}

/** What a run found and how: the page and `get_harness_run` read the same one. */
export type RunResult = Pick<RunPageModel, "arms" | "gain" | "proof" | "training" | "tried">;

export function runResult(input: {
  run: HarnessRunRow;
  arms: readonly HarnessArmResultRow[];
  agentAnswers: AgentAnswers;
  /** What the person asked in each test case, when the project keeps captured text. */
  questions: ReadonlyMap<string, string>;
  /** What each arm answered, by case. */
  answers: ReadonlyMap<ArmName, ArmAnswers>;
  /** Whether the project lets Ratel read captured text. */
  readable: boolean;
  /** The eval rules of the run, when no answer names them. */
  defaultRules: readonly string[];
}): RunResult {
  const { run, arms, agentAnswers, questions, answers, readable, defaultRules } = input;
  const unreliable = run.outcomeCode === "unreliable";
  const [method] = run.methods;
  const views =
    arms.length === 0
      ? null
      : arms
          .toSorted((a, b) => Number(b.arm === "baseline") - Number(a.arm === "baseline"))
          .map((row) => armView(row, { run, arms, unreliable }));
  const tried = triedOf(method && run.progress[method]);
  const rules = rulesOf(answers);
  return {
    arms: views,
    tried,
    gain: views && gainOf(run, views),
    proof: proofOf({
      arms: arms.filter(({ status }) => status === "completed"),
      answers,
      questions,
      readable,
      hrefOf: (id) => turnHref(run.projectId, id),
    }),
    training: trainingOf(run, {
      tried,
      agentAnswers,
      rules: rules.length > 0 ? rules : defaultRules,
      tested:
        arms.length > 0 && arms.every(({ status }) => status === "completed")
          ? Math.max(...arms.map((row) => row.cases))
          : null,
    }),
  };
}

export function runPageModel(input: {
  run: HarnessRunRow;
  candidates: readonly HarnessCandidateRow[];
  /** The text of each prompt candidate, by its id. */
  texts: ReadonlyMap<string, string>;
  arms: readonly HarnessArmResultRow[];
  agentAnswers: AgentAnswers;
  result: RunResult;
  /** Where each candidate is on its way to the agent, by its id. */
  ships: ReadonlyMap<string, ShipState>;
  track: LiveTrack | "unavailable" | null;
  /** Whether the project's own agent can test it. Null: nothing asks for it. */
  ownAgent?: OwnAgent | null;
}): RunPageModel {
  const { run, candidates, texts, arms, agentAnswers, result, ships, track, ownAgent } = input;
  const gepa = candidates.find(({ kind }) => kind === "prompt");
  const text = gepa && texts.get(gepa.id);
  const ace = candidates.find(({ kind }) => kind === "playbook");
  const [method] = run.methods;
  const warnings = arms.map(({ costChange }) => costWarning(costChange));
  return {
    id: run.id,
    name: runName(run),
    part: partOfRun(run),
    state: runState(run),
    method: methodText(run),
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
    spendUsd: run.spendUsd,
    agentAnswers,
    cases: run.split && {
      train: run.split.train.length,
      validation: run.split.validation.length,
      test: run.split.test.length,
    },
    outcome: outcomeOf(run, newLessonsOf(run, ace)),
    nextTest: isUntested(run) && ownAgent ? nextTest(ownAgent) : null,
    // The result says it already.
    notes: run.notes.filter((note) => !warnings.includes(note)),
    progress: method
      ? {
          method: METHOD_NAMES[method],
          phase: PHASES[run.progress[method]?.phase ?? "waiting"],
          steps: run.progress[method]?.steps ?? 0,
          message: run.progress[method]?.message ?? null,
        }
      : null,
    now: runNow(run, result.tried, agentAnswers),
    ...result,
    evaluator: run.evaluator,
    standIn: standInOf(arms),
    live: track && liveView(track),
    prompt:
      gepa && text !== undefined
        ? {
            text,
            old: run.baseText,
            changes: promptChanges(run.baseText, text),
            diff: diffLines(run.baseText, text),
            inCatalog: run.promptId !== null,
            ship: shipView(gepa, ships),
          }
        : null,
    playbook: ace?.playbook
      ? playbookView(run.basePlaybook, ace.playbook, shipView(ace, ships))
      : null,
  };
}

function playbookView(
  base: Playbook | null,
  playbook: Playbook,
  ship: ShipView,
): RunPageModel["playbook"] {
  const old = base && base.items.length > 0 ? base : null;
  const markdownOf = (one: Playbook | null) => (one && playbookSection(one)) ?? "";
  const textsOf = (one: Playbook | null) => (one?.items ?? []).map(({ text }) => text);
  const markdown = markdownOf(playbook);
  return {
    items: playbook.items,
    markdown,
    old: old && { items: old.items, markdown: markdownOf(old) },
    changes: lessonChanges(textsOf(old), textsOf(playbook)),
    diff: diffLines(markdownOf(old), markdown),
    ship,
  };
}

const VERDICT_TONES: Record<LiveTrack["verdict"], StateTone> = {
  better: "success",
  no_change: "neutral",
  worse: "danger",
  not_enough_data: "neutral",
};

function liveView(track: LiveTrack | "unavailable"): LiveView {
  if (track === "unavailable") {
    return {
      liveAt: null,
      what: null,
      verdict: null,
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
    verdict,
    liveAt: track.liveAt.toISOString(),
    what: ARMS[track.arm].what,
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
  const newest = ship?.history[0];
  return {
    candidateId: id,
    kind,
    state: ship?.state ?? "closed",
    canShip: ship?.canShip ?? false,
    canMark: ship?.canMark ?? false,
    reason: ship?.reason ?? null,
    changed: ship?.changed ?? null,
    version: ship?.shipment?.version ?? null,
    shippedAt: ship?.shipment?.shippedAt.toISOString() ?? null,
    endedAt: ship?.shipment?.endedAt?.toISOString() ?? null,
    live: newest
      ? {
          how: newest.how,
          match: newest.match,
          since: newest.liveAt.toISOString(),
          until: newest.endedAt?.toISOString() ?? null,
        }
      : null,
  };
}

function runName(run: HarnessRunRow): string {
  if (partOfRun(run) === "playbook") {
    return run.promptName ? `Playbook for ${run.promptName}` : "Playbook";
  }
  return `Prompt ${run.promptName ?? "(not in the Catalog)"}`;
}

function methodText({ methods: [method] }: HarnessRunRow): string {
  return method ? METHOD_NAMES[method] : "Not started";
}

export function runState({ status, outcomeCode }: HarnessRunRow): RunState {
  const ended = (label: string, tone: StateTone) => ({ label, tone, open: false });
  if (status === "queued") return { label: "Waiting", tone: "neutral", open: true };
  if (status === "training") return { label: "Learning", tone: "info", open: true };
  if (status === "scoring") return { label: "Testing", tone: "info", open: true };
  if (status === "refused") return ended("Stopped", "warning");
  if (status === "failed") return ended("Failed", "danger");
  if (outcomeCode === "no_candidate") return ended("Nothing better found", "neutral");
  if (outcomeCode === "unreliable") return ended("Not reliable", "warning");
  if (outcomeCode === UNTESTED) return ended("Not tested", "warning");
  return ended("Done", "success");
}

/** The lessons that the live playbook of the start did not have. */
function newLessonsOf(run: HarnessRunRow, ace: HarnessCandidateRow | undefined): number {
  const old = new Set(run.basePlaybook?.items.map(({ text }) => text));
  return ace?.playbook?.items.filter(({ text }) => !old.has(text)).length ?? 0;
}

function outcomeOf(run: HarnessRunRow, newLessons: number) {
  const { status, outcomeCode, outcomeMessage } = run;
  if (!outcomeMessage) return null;
  if (status === "failed") {
    return { tone: "danger" as const, title: "The run failed", text: outcomeMessage };
  }
  if (status === "refused") {
    return { tone: "warning" as const, title: "The run stopped", text: outcomeMessage };
  }
  if (isUntested(run)) {
    const title = untestedTitle(partOfRun(run), newLessons);
    return { tone: "warning" as const, title, text: outcomeMessage };
  }
  return outcomeCode === "unreliable"
    ? { tone: "warning" as const, title: "The scores are not reliable", text: outcomeMessage }
    : { tone: "info" as const, title: "Nothing better found", text: outcomeMessage };
}

function armView(
  row: HarnessArmResultRow,
  context: {
    run: HarnessRunRow;
    arms: readonly HarnessArmResultRow[];
    unreliable: boolean;
  },
): ArmView {
  const { run, arms, unreliable } = context;
  const { arm } = row;
  const base = { arm, ...ARMS[arm] };
  if (row.status !== "completed") {
    return {
      ...base,
      state: row.status === "pending" ? "running" : "failed",
      message: row.message,
      passed: 0,
      scored: 0,
      invalid: 0,
      passRate: null,
      interval: null,
      costUsd: null,
      latencyMs: null,
      verdict: null,
      costChange: null,
      evalRunHrefs: [],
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
    verdict:
      changed && !unreliable
        ? verdictOf(changed.better.length, changed.worse.length, scored, {
            tested: row.cases,
            all: run.split?.test.length ?? row.cases,
          })
        : null,
    costChange: row.costChange,
    evalRunHrefs:
      row.ref && "experimentId" in row.ref
        ? [...(row.ref.earlier ?? []), row.ref.experimentId].map((id) =>
            experimentHref(run.projectId, id),
          )
        : [],
  };
}

/** The state is the plan of `train.ts`, which keeps each candidate that it scores. */
function triedOf(progress: MethodProgress | undefined): number | null {
  const state = progress?.state as { proposals?: unknown } | undefined;
  return Array.isArray(state?.proposals) ? state.proposals.length : null;
}

function runNow(
  run: HarnessRunRow,
  tried: number | null,
  { training, test }: AgentAnswers,
): RunNow | null {
  const part = partOfRun(run) === "playbook" ? "playbook" : "prompt";
  if (run.status === "queued") {
    return {
      title: "The run waits to start",
      text: "It starts by itself in a minute or two. You can leave this page.",
      share: null,
    };
  }
  if (run.status === "training") {
    const until = [
      ...(tried ? [`${tried} ${part}${tried === 1 ? "" : "s"} tried`] : []),
      ...(training > 0
        ? [`${training} of at most ${MAX_TRAINING_ANSWERS} answers asked from the agent`]
        : []),
    ].join(", ");
    return {
      title: `The run learns a better ${part}`,
      text: `It reads past answers of your agent, tries at most ${MAX_CANDIDATES} small changes and keeps the best one.${until ? ` Until now: ${until}.` : ""} You can leave this page.`,
      share: null,
    };
  }
  if (run.status !== "scoring") return null;
  const count = run.split?.test.length ?? 0;
  const looks = LOOKS.filter((look) => look < count);
  const text = [
    `The agent answers the same test cases with the old ${part} and with the new one, at most ${count}.`,
    ...(looks.length > 0
      ? [`After ${listOf(looks.map(String))} cases the test stops if the result is clear.`]
      : []),
  ].join(" ");
  const of = 2 * count;
  // The runs of a sandbox start together, so nothing says how many ended.
  const isCounted = run.evaluator === "stand-in" && of > 0;
  return {
    title: `The run tests the new ${part}`,
    text: isCounted ? `${text} ${test} of at most ${of} test answers are done.` : text,
    share: isCounted ? Math.min(1, test / of) : null,
  };
}

/** Each number comes from the run, because a later version of the training can use other ones. */
function trainingOf(
  run: HarnessRunRow,
  {
    tried,
    agentAnswers,
    rules,
    tested,
  }: {
    tried: number | null;
    agentAnswers: AgentAnswers;
    rules: readonly string[];
    /** The cases that the finished test used. Null: it did not finish. */
    tested: number | null;
  },
): TrainingFact[] {
  const { split, spendUsd, evaluator } = run;
  const isPlaybook = partOfRun(run) === "playbook";
  const answers = agentAnswers.training + agentAnswers.test;
  const facts: Array<TrainingFact | null> = [
    split && {
      id: "tasks",
      label: "Tasks read",
      text: `${tasks(split.train.length)} from your traces to learn from${split.validation.length > 0 ? `, and ${split.validation.length} more to choose the best version` : ""}`,
    },
    tried === null
      ? null
      : {
          id: "versions",
          label: "Versions tried",
          text: `${tried} ${isPlaybook ? "playbook" : "prompt"}${tried === 1 ? "" : "s"}`,
        },
    split && {
      id: "test",
      label: "Test cases",
      text:
        tested !== null && tested < split.test.length
          ? `${tested} of ${split.test.length}, from sessions that the training did not read. The test stopped early, because its result was clear`
          : `${split.test.length}, from sessions that the training did not read`,
    },
    answers > 0
      ? {
          id: "answers",
          label: "Agent answers",
          text: `${agentAnswers.training} to train and ${agentAnswers.test} to test`,
        }
      : null,
    spendUsd > 0
      ? {
          id: "cost",
          label: "Cost",
          text: `${fmtCost(spendUsd)} of model calls${evaluator === "sandbox" ? ", without the runs of your own agent" : ""}`,
        }
      : null,
    rules.length > 0
      ? { id: "rules", label: rules.length === 1 ? "Eval rule" : "Eval rules", text: listOf(rules) }
      : null,
  ];
  return facts.filter((fact) => fact !== null);
}

function gainOf(run: HarnessRunRow, arms: readonly ArmView[]): GainView | null {
  const before = arms.find(({ arm }) => arm === "baseline");
  const after = arms.find(({ arm }) => arm !== "baseline");
  if (before?.passRate == null || after?.passRate == null) return null;
  // A playbook run on a live playbook compares the new lessons with the old ones.
  const old = run.basePlaybookVersion !== null;
  const labels =
    after.arm === "prompt"
      ? { before: "Old prompt", after: "New prompt" }
      : old
        ? { before: "Old playbook", after: "New playbook" }
        : { before: "Without it", after: "With the playbook" };
  const pair = {
    before,
    after,
    labels,
    cost: costOf(after.costChange),
    against: measuredAgainst(run),
  };
  if (!after.verdict) {
    return {
      ...pair,
      kind: "unreliable",
      title: "This run has no result",
      headline: "Not a result",
      text: "The scores are not reliable, so they do not say which one is better.",
    };
  }
  const { kind, text } = after.verdict;
  // From the rates as the page shows them, so that the three numbers agree.
  const points = Math.round(after.passRate * 100) - Math.round(before.passRate * 100);
  const size = `${Math.abs(points)} ${Math.abs(points) === 1 ? "point" : "points"}`;
  const difference = points === 0 ? "No difference" : `${points > 0 ? "+" : "\u2212"}${size}`;
  const than =
    after.arm === "prompt"
      ? "than the old prompt"
      : `than ${old ? "the old" : "without the"} playbook`;
  const proof = kind === "close" ? "not proven" : `${kind} ${than}`;
  return {
    ...pair,
    kind,
    title: titleOf(kind, after.arm, old, before.passRate, after.passRate),
    headline: `${difference}, ${proof}`,
    text,
  };
}

function costOf(change: number | null): GainView["cost"] {
  if (change === null) return null;
  const isMuchMore = change > COST_WARNING;
  if (Math.abs(change) < 0.005) return { text: "Each answer costs about the same.", isMuchMore };
  const size = `${formatPercent(Math.abs(change))} ${change > 0 ? "more" : "less"}`;
  return { text: `Each answer costs about ${size}.`, isMuchMore };
}

function titleOf(
  kind: Separation,
  arm: ArmName,
  old: boolean,
  before: number,
  after: number,
): string {
  const [was, now] = [formatPercent(before), formatPercent(after)];
  const name = arm === "prompt" ? "new system prompt" : "new playbook";
  const passes =
    arm === "prompt" || old
      ? `${kind === "better" ? "New" : "The new"} ${name.slice(4)} passes ${now} of your test cases. The old one passed ${was}.`
      : `With the playbook, your agent passes ${now} of your test cases. Without it, ${was}.`;
  if (kind === "close") return `No clear gain. ${passes}`;
  if (kind === "worse") return `The ${name} is worse. ${passes}`;
  return passes;
}

/** Which live versions the gain is on top of. An older run did not keep its playbook. */
export function measuredAgainst(run: HarnessRunRow): string {
  const { promptId, promptName, baseVersion, basePlaybookVersion: playbook } = run;
  const prompt = promptId
    ? `prompt version ${baseVersion} (${promptName})`
    : "the prompt in your traces";
  if (partOfRun(run) === "playbook") {
    if (playbook !== null) {
      return `On top of ${prompt}, against playbook version ${playbook}, which it replaces.`;
    }
    return run.part ? `On top of ${prompt}, against no playbook.` : `On top of ${prompt}.`;
  }
  const also = playbook !== null ? `, with playbook version ${playbook} in both` : "";
  return `On top of ${prompt}${also}.`;
}

function verdictOf(
  better: number,
  worse: number,
  scored: number,
  { tested, all }: { tested: number; all: number },
): { kind: Separation; text: string } {
  const kind = separation(better, worse);
  if (better + worse === 0) return { kind, text: "No case has another result than before." };
  const counts = `${cases(better)} improved and ${worse} regressed`;
  if (kind === "better") return { kind, text: `The test proves it: ${counts}.` };
  if (kind === "worse") return { kind, text: `The test proves it: ${counts}.` };
  const close = `The test cannot tell the two apart: ${counts}. Chance alone can do that.`;
  if (better <= worse) return { kind, text: close };
  // It leads and stopped early: the cases that were left could not prove it (`isDecided`).
  if (tested < all) {
    return { kind, text: `${close} The ${all - tested} cases that were left could not prove it.` };
  }
  const tooSmall = `This test of ${cases(scored)} is too small to prove a gain of this size: with ${worse} regressed, at least ${neededToProve(worse)} must improve.`;
  return { kind, text: `${close} ${tooSmall}` };
}

function standInOf(arms: readonly HarnessArmResultRow[]): StandInView | null {
  const facts = arms.flatMap(({ standIn }) => standIn ?? []);
  // The baseline measures the fidelity, and a run copies it to each arm.
  const baseline = arms.find(({ arm }) => arm === "baseline")?.standIn ?? facts[0];
  if (!baseline) return null;
  const all = (pick: (one: StandInFacts) => string[]) => [...new Set(facts.flatMap(pick))];
  const replaced = all((one) => one.replacedModels);
  const { fidelity, madeUpShare, oneStep } = baseline;
  const models = all((one) => one.models);
  return {
    summary: [
      fidelity && fidelity.total > 0
        ? `Fidelity: with the prompt as it is, it did what your traces show in ${fidelity.matched} of ${fidelity.total} cases (${formatPercent(fidelity.matched / fidelity.total)}).`
        : "Fidelity: not known. No case could be compared with your traces.",
      ...(models.length > 0 ? [`It ran on ${models.join(", ")}.`] : []),
      ...(madeUpShare === null
        ? []
        : [
            `A model made up ${formatPercent(madeUpShare)} of the tool answers, because no trace had them.`,
          ]),
    ].join(" "),
    fidelity,
    madeUpShare,
    models,
    oneStep: oneStep?.cases
      ? {
          ...oneStep,
          text: `${oneStep.cases} of ${oneStep.of} cases are long tasks, scored on one step each. That score says that the next action is right. It does not say that the whole task succeeds.`,
        }
      : null,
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

function tasks(count: number): string {
  return count === 1 ? "1 task" : `${count} tasks`;
}

function cases(count: number): string {
  return count === 1 ? "1 case" : `${count} cases`;
}

function listOf(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
