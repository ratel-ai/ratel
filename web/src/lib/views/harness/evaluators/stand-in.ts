import type { PriceBook } from "@/lib/ingest/pricing";
import { getLogger } from "@/lib/platform/logger";
import type { ModelCall } from "@/lib/views/eval-gate/calls";
import { CANT_SIMULATE } from "@/lib/views/eval-gate/method";
import { type AgentModel, type EvalModels, SpendMeter } from "@/lib/views/eval-gate/models";
import { MAX_FULL_CALLS, replayStep, stepOf } from "@/lib/views/eval-gate/one-step";
import {
  type Recording,
  type ReplayDeps,
  readRecording,
  replayAsRecorded,
} from "@/lib/views/eval-gate/replay";
import type { ReplayFacts, RunRecord, SideTrace } from "@/lib/views/eval-gate/types";
import type { EvalScorer } from "@/lib/views/evals/domain/eval";
import type { TrialRecord } from "@/lib/views/evals/domain/score";
import type { JudgeDeps } from "@/lib/views/evals/judge";
import { scoreRecord } from "@/lib/views/evals/score-record";
import { type HarnessEvaluator, hashOf, judgeOf } from "../evaluator";
import { metered } from "../metered-judge";
import { addModelSpend, holdModelSpend, type ModelSpendDeps } from "../model";
import {
  playbookOf,
  playbookSection,
  recordedSection,
  variantText,
  withoutPlaybook,
} from "../playbook";
import { servedTexts } from "../queries";
import { type PromptOfRun, systemOf } from "../recorded-prompt";
import type { HarnessRunRow } from "../schema";
import type {
  HarnessCase,
  HarnessVariant,
  StandInCase,
  StandInFacts,
  Tokens,
  VariantScore,
} from "../types";
import { caseScoreOf, variantScoreOf } from "../variant-score";
import { needsWholeTask, scoreStep } from "./one-step";

/**
 * Scores a variant when the project has no agent that Ratel can run: Ratel's own agent runs each
 * case on the replay loop of the eval gate, with the conversation, the system prompt, the tools and
 * the model of the trace. Only the system prompt changes: it gets the live prompt and the live
 * playbook in place of the ones that the trace recorded, and then the part that the variant changes. The recording answers a tool
 * call that it has, and a model makes up the other answers. Nothing calls the project's agent or
 * its tools.
 *
 * A long run (more than `MAX_FULL_CALLS` model calls) replays one step in place of all of them, when
 * the scorers can judge one.
 *
 * The cases run in slices: a job runs some, and the ref keeps each one for the next job.
 */

/** A recorded run with its model calls. */
export type RecordedRun = { run: RunRecord; calls: readonly ModelCall[] };

export type StandInPorts = {
  models(projectId: string): Promise<EvalModels>;
  /** The recorded runs of these turns. A turn that is not stored any more is absent. */
  recordings(projectId: string, turnIds: readonly string[]): Promise<Map<string, RecordedRun>>;
  prices(projectId: string): Promise<PriceBook>;
  dailyBudgetUsd: number;
  maxSteps: number;
};

export type StandInDeps = StandInPorts & ModelSpendDeps & { judge: JudgeDeps };

/** No case starts after this: the job has other work, and the cases that run must end. */
const SLICE_MS = 45_000;
const CONCURRENCY = 4;
/** The most that the model calls of one case can cost. It is held while the case runs. */
export const CASE_CAP_USD = 1;
/** The recordings that the check before a run reads at a time: they hold whole conversations. */
const READ_AT_ONCE = 10;
const OVER_CAP = `The case needs more than ${CASE_CAP_USD} USD of model calls.`;
const NO_TOOLS = "The run called tools, and its traces have no tool definitions.";
const NO_PROMPT = "The run has no recorded system prompt.";

const logger = getLogger("harness/stand-in");

export function createStandInEvaluator(
  run: HarnessRunRow,
  scorers: readonly EvalScorer[],
  deps: StandInDeps,
): HarnessEvaluator {
  const deadline = deps.now().getTime() + SLICE_MS;
  return {
    kind: "stand-in",
    sandboxRuns: () => 0,

    async inspect(split) {
      const seen = { tests: 0, noTools: 0 };
      const systems = new Map<string, string | null>();
      const tests = new Set(split.test.map(({ id }) => id));
      const ids = [...split.train, ...split.validation, ...split.test].map(({ id }) => id);
      for (let at = 0; at < ids.length; at += READ_AT_ONCE) {
        const chunk = ids.slice(at, at + READ_AT_ONCE);
        for (const [id, recorded] of await deps.recordings(run.projectId, chunk)) {
          const recording = readRecording(recorded.run, recorded.calls);
          if (!recording) continue;
          if (lacksTools(recorded.run, recording)) {
            seen.noTools += 1;
            continue;
          }
          if (tests.has(id)) seen.tests += 1;
          systems.set(id, recording.system ?? null);
        }
      }
      if (seen.tests === 0) {
        return seen.noTools > 0
          ? {
              ok: false,
              code: "no_tool_definitions",
              message:
                "The traces have tool calls and no tool definitions, so a stand-in agent has no tools to call. Send the tool definitions with each model call.",
            }
          : {
              ok: false,
              code: "no_recordings",
              message:
                "No model call of the test cases has its messages, so a stand-in agent cannot run them. Turn on content capture in the agent.",
            };
      }
      const notes =
        systems.size < ids.length
          ? [
              `${ids.length - systems.size} of ${ids.length} cases cannot run on the stand-in agent.`,
            ]
          : [];
      return { ok: true, systems, notes };
    },

    // The model of a case comes from its trace, so the same case has the same one.
    async scoreKey(variant) {
      return hashOf({
        evaluator: "stand-in",
        scorers,
        judge: await judgeOf(run, scorers, deps.judge),
        maxSteps: deps.maxSteps,
        prompt: run.promptId,
        promptRecorded: run.promptRecorded,
        // A trace with another prompt keeps it, but only when the variant has the live one.
        live: variant.prompt === null,
        text: variantText(run, variant),
      });
    },

    async evaluate({ cases, variant, ref, save }) {
      const { projectId } = run;
      const models = await deps.models(projectId);
      if (!models.agent) return { status: "refused", message: `${CANT_SIMULATE.noModel}.` };
      const done = new Map(
        (ref && "standIn" in ref ? ref.standIn : []).map((one) => [one.score.caseId, one]),
      );
      const open = cases.filter(({ id }) => !done.has(id));
      const prices = open.length > 0 ? await deps.prices(projectId) : undefined;
      const prompt = { live: run.baseText, served: await servedTexts(run, deps.db) };
      const halt = { reason: null as string | null, notEnabled: new Set<string>() };
      let saved = Promise.resolve();
      // One at a time, so an older list never replaces a newer one.
      const keep = () => {
        saved = saved.then(() => save?.({ standIn: [...done.values()] }));
        return saved;
      };
      let hasMoney = true;
      const lane = async () => {
        while (hasMoney && !halt.reason && deps.now().getTime() < deadline) {
          const next = open.shift();
          if (!next) return;
          if (!(await holdModelSpend(run, CASE_CAP_USD, deps))) {
            hasMoney = false;
            return;
          }
          const meter = new SpendMeter(CASE_CAP_USD);
          const judged = { usd: 0 };
          try {
            const judge = metered(deps.judge, judged);
            const result = await runCase(next, variant, prompt, {
              models,
              meter,
              halt,
              prices,
              judge,
            });
            // The key is refused: the case says nothing.
            if (!halt.reason) {
              done.set(next.id, result);
              await keep();
            }
          } finally {
            await addModelSpend(run.id, meter.usd + judged.usd - CASE_CAP_USD, deps);
          }
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, lane));
      if (halt.reason) return { status: "failed", message: `${halt.reason}.` };
      const ran = cases.flatMap(({ id }) => done.get(id) ?? []);
      if (ran.length < cases.length) {
        // With no money left, the run waits: the budget has room again within a day.
        if (!hasMoney) logger.info({ project_id: projectId, run_id: run.id }, "harness_no_budget");
        return { status: "pending", ref: { standIn: ran } };
      }
      return { status: "completed", score: scoreOf(run, variant, ran), ref: { standIn: ran } };
    },
  };

  async function runCase(
    one: HarnessCase,
    variant: HarnessVariant,
    ofRun: PromptOfRun,
    call: {
      models: EvalModels;
      meter: SpendMeter;
      halt: { reason: string | null; notEnabled: Set<string> };
      prices: PriceBook | undefined;
      judge: JudgeDeps;
    },
  ): Promise<StandInCase> {
    const recorded = (await deps.recordings(run.projectId, [one.id])).get(one.id);
    const recording = recorded && readRecording(recorded.run, recorded.calls);
    if (!recording) return invalid(one, `${CANT_SIMULATE.noPrompts}.`);
    if (lacksTools(recorded.run, recording)) return invalid(one, NO_TOOLS);
    if (!one.content) return invalid(one, "The case has no captured text.");
    // In each arm, so the arms keep the same cases.
    if (run.promptRecorded && !recording.system?.trim()) return invalid(one, NO_PROMPT);
    const long = stepOf(recorded.run, recorded.calls);
    const step = long && !needsWholeTask(scorers, one.content) ? long : null;
    const recordedSystem = (step?.recording ?? recording).system ?? "";
    const candidate = variant.prompt?.text ?? null;
    const system = recordedSystem.trim()
      ? systemOf(withoutPlaybook(recordedSystem), ofRun, candidate)
      : // The trace has no prompt. The Catalog can have the live one.
        { text: candidate ?? ofRun.live, found: true };
    const prompt = {
      text: system.text === recordedSystem ? null : system.text,
      append: playbookSection(playbookOf(run, variant)),
    };
    const section = prompt.append?.trimEnd() ?? null;
    const promptOfCase = {
      changedSystem:
        recordedSystem.trim() !== "" &&
        (system.text !== withoutPlaybook(recordedSystem) ||
          section !== recordedSection(recordedSystem)),
      replacedWholePrompt: !system.found && candidate !== null,
      keptOtherPrompt: !system.found && candidate === null && run.promptId !== null,
    };
    const { models, tokens } = counted(call.models);
    const replayDeps: ReplayDeps = {
      models,
      spend: call.meter,
      maxSteps: deps.maxSteps,
      toolDefs: new Map(),
      halt: call.halt,
      budgetNote: OVER_CAP,
      trace: { keepText: true },
      ...(call.prices ? { prices: call.prices } : {}),
    };
    if (step) {
      const next = await replayStep(recorded.run, step, replayDeps, prompt);
      if (!next.ok) return invalid(one, next.reason);
      const { model, replacedModel, tookRecordedPath, costUsd, latencyMs } = next;
      return {
        score: await scoreStep(run, one.id, one.content, step, next, scorers, call.judge),
        costUsd,
        latencyMs,
        tokens,
        replay: {
          model,
          replacedModel,
          tookRecordedPath,
          toolAnswers: 0,
          madeUpAnswers: 0,
          ...promptOfCase,
          extent: "one-step",
        },
      };
    }
    const outcome = await replayAsRecorded(recorded.run, recorded.calls, replayDeps, {
      prompt,
      facts: true,
    });
    if (!outcome.ok) return invalid(one, outcome.reason);
    const { view, trace, facts } = outcome;
    if (!trace || !facts) throw new Error("the replay has no trace");
    const costUsd = view.costUsd ?? null;
    const latencyMs = view.latencyMs ?? null;
    const record = recordOf(trace, { costUsd, latencyMs });
    // An agent that does not answer fails, as one that breaks in a sandbox.
    const {
      result,
      invalidReason,
      scorers: results,
    } = facts.capped
      ? {
          result: "fail" as const,
          invalidReason: `The agent did not answer in ${deps.maxSteps} steps.`,
          scorers: [],
        }
      : await scoreRecord(run, record, one.content, scorers, call.judge);
    return {
      score: caseScoreOf({
        caseId: one.id,
        result,
        trials: [{ reason: invalidReason, scorers: results }],
        scorers,
        shown: {
          output: typeof record.output === "string" ? record.output : null,
          toolCalls: record.toolCalls,
        },
      }),
      costUsd,
      latencyMs,
      tokens,
      replay: {
        ...replayOf(facts, trace),
        ...promptOfCase,
        extent: long ? "long-in-full" : "full",
      },
    };
  }
}

/** The same models, with a count of what the agent uses. A made-up tool answer is not of the agent. */
function counted(models: EvalModels): { models: EvalModels; tokens: Tokens } {
  const tokens: Tokens = { input: 0, output: 0 };
  const { agent } = models;
  if (!agent) return { models, tokens };
  const counting = (model: AgentModel): AgentModel => ({
    ...model,
    async next(input) {
      const reply = await model.next(input);
      tokens.input += reply.usage.inputTokens;
      tokens.output += reply.usage.outputTokens;
      return reply;
    },
  });
  const agentOf: typeof agent = (context) => {
    const model = agent(context);
    return model && counting(model);
  };
  return { models: { ...models, agent: agentOf }, tokens };
}

/** What the scorers read of a replay, as they read a sandbox trial. */
function recordOf(
  { answers, transcript = [] }: SideTrace,
  { costUsd, latencyMs }: { costUsd: number | null; latencyMs: number | null },
): TrialRecord {
  const last = transcript.at(-1);
  return {
    output: last?.role === "assistant" ? last.text : null,
    toolCalls: answers.map(({ tool, args, result, isError }) => ({
      name: tool,
      arguments: args ?? {},
      ...(isError ? { error: result ?? "" } : { result: jsonOr(result) }),
    })),
    durationMs: latencyMs ?? 0,
    costUsd,
    // The replay loop gives the cost and not the tokens.
    inputTokens: null,
    outputTokens: null,
  };
}

export function jsonOr(text: string | undefined): unknown {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return text;
  }
}

function replayOf(
  facts: ReplayFacts,
  { answers }: SideTrace,
): Omit<
  NonNullable<StandInCase["replay"]>,
  "extent" | "replacedWholePrompt" | "keptOtherPrompt" | "changedSystem"
> {
  return {
    model: facts.model,
    replacedModel: facts.recordedModel,
    tookRecordedPath: facts.controlMatchesRecording,
    toolAnswers: answers.length,
    madeUpAnswers: answers.filter(({ source }) => source === "stand-in").length,
  };
}

function lacksTools(run: RunRecord, { tools, calls, earlier }: Recording): boolean {
  const called =
    calls.length > 0 || earlier.length > 0 || run.steps.some(({ kind }) => kind === "invoke");
  return called && tools.length === 0;
}

function invalid({ id }: HarnessCase, reason: string): StandInCase {
  const score = caseScoreOf({
    caseId: id,
    result: "invalid",
    trials: [{ reason, scorers: [] }],
    scorers: [],
    shown: null,
  });
  return { score, costUsd: null, latencyMs: null, replay: null };
}

function scoreOf(
  run: Pick<HarnessRunRow, "promptRecorded" | "promptId">,
  variant: HarnessVariant,
  ran: readonly StandInCase[],
): VariantScore {
  const replays = ran.flatMap(({ replay }) => replay ?? []);
  const sum = (of: (replay: (typeof replays)[number]) => number) =>
    replays.reduce((total, replay) => total + of(replay), 0);
  const answers = sum(({ toolAnswers }) => toolAnswers);
  const whole = replays.filter(({ replacedWholePrompt }) => replacedWholePrompt).length;
  const kept = replays.filter(({ keptOtherPrompt }) => keptOtherPrompt).length;
  const extents = (extent: string) => replays.filter((replay) => replay.extent === extent).length;
  const longInFull = extents("long-in-full");
  const isBaseline = !variant.prompt && !variant.playbook;
  const olderTraces = isBaseline ? replays.filter(({ changedSystem }) => changedSystem).length : 0;
  const promptRecorded = run.promptRecorded || run.promptId !== null;
  const standIn: StandInFacts = {
    models: [...new Set(replays.map(({ model }) => model))],
    replacedModels: [...new Set(replays.flatMap(({ replacedModel }) => replacedModel ?? []))],
    fidelity: isBaseline
      ? {
          matched: replays.filter(({ tookRecordedPath }) => tookRecordedPath).length,
          total: replays.length,
        }
      : null,
    madeUpShare: answers > 0 ? sum(({ madeUpAnswers }) => madeUpAnswers) / answers : null,
    promptRecorded,
    oneStep: { cases: extents("one-step"), of: replays.length },
    ...(olderTraces > 0 ? { olderTraces } : {}),
    notes: [
      ...(promptRecorded
        ? []
        : ["The agent ran without its real system prompt: the traces do not have it."]),
      ...(promptRecorded && !run.promptRecorded
        ? ["The traces have no system prompt, so the agent ran with the live one of the Catalog."]
        : []),
      ...(whole > 0
        ? [
            `In ${whole} of ${replays.length} cases the recorded system prompt does not have the prompt of the run, so the candidate took the place of all of it.`,
          ]
        : []),
      ...(kept > 0
        ? [
            `In ${kept} of ${replays.length} cases the recorded system prompt has no version of the Catalog prompt, so the agent ran with the recorded one.`,
          ]
        : []),
      ...(longInFull > 0
        ? [
            `${longInFull} of ${replays.length} cases have more than ${MAX_FULL_CALLS} model calls and ran in full, because a scorer needs the final answer of the task.`,
          ]
        : []),
    ],
  };
  const valid = ran.filter(({ score }) => score.result !== "invalid");
  return {
    ...variantScoreOf(
      ran.map(({ score }) => score),
      valid,
    ),
    standIn,
  };
}
