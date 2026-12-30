import { getDb } from "@/lib/platform/db/client";
import { createDrizzleExperimentStore } from "@/lib/views/evals/adapters/drizzle-experiment-store";
import type { ExperimentStore } from "@/lib/views/evals/ports/experiment-store";
import { contentOptIn } from "@/lib/views/session-replay/runs";
import type { HarnessDb } from "./queries";
import type { HarnessArmResultRow, HarnessRunRow } from "./schema";
import type { ArmName, CaseResult, RuleResult, SandboxRef } from "./types";
import { OUTPUT_CHARS } from "./variant-score";

/**
 * What the agent answered in each test case of an arm, and what each eval rule said about it. A run
 * does not copy this text: the stand-in agent keeps it in the `ref` of its arm, and a sandbox in the
 * trials of its eval run. No text leaves this file when the project does not let Ratel read it.
 */

export type ArmAnswer = {
  /** Cut to `OUTPUT_CHARS`. */
  output: string | null;
  /** Why there is no output. Null when there is one. */
  missing: string | null;
  rules: RuleResult[];
  /** Why the case has its result, when no rule says it: the error of the agent, for example. */
  reasons: string[];
};
export type ArmAnswers = ReadonlyMap<string, ArmAnswer>;

export type AnswersDeps = {
  /** Whether the project lets Ratel read captured text now. */
  readContent(projectId: string): Promise<boolean>;
  experiments: Pick<ExperimentStore, "get" | "trials" | "outputPreviews">;
};

export function liveAnswersDeps(db: HarnessDb = getDb()): AnswersDeps {
  return {
    readContent: (projectId) => contentOptIn(projectId, db),
    experiments: createDrizzleExperimentStore(db),
  };
}

export const NO_CONSENT =
  "This project does not let Ratel read captured text. An admin can turn on content reading in Settings.";
const NO_ANSWER = "The agent gave no answer.";
const NOT_KEPT = "The run did not keep this answer.";
const DELETED = "The eval run with this answer was deleted.";
const OTHER_TEXT =
  "The agent did not use the text of this test, so this answer does not count for or against it.";

/** The answers of each arm that completed, by the turn of the case. */
export async function loadArmAnswers(
  run: Pick<HarnessRunRow, "projectId" | "split">,
  arms: readonly HarnessArmResultRow[],
  readable: boolean,
  deps: Pick<AnswersDeps, "experiments">,
): Promise<Map<ArmName, ArmAnswers>> {
  const done = arms.filter(({ status }) => status === "completed");
  const answers = await Promise.all(
    done.map(async (row): Promise<[ArmName, ArmAnswers]> => {
      const results = row.caseResults ?? [];
      const found =
        row.ref && "experimentId" in row.ref
          ? await fromSandbox(run, row.ref, results, deps)
          : fromStandIn(row);
      return [
        row.arm,
        new Map(
          results.map(({ caseId }) => {
            const answer = found.get(caseId) ?? noAnswer(NOT_KEPT);
            return [caseId, readable ? answer : withoutText(answer)] as const;
          }),
        ),
      ];
    }),
  );
  return new Map(answers);
}

function fromStandIn({ ref }: HarnessArmResultRow): ArmAnswers {
  const ran = ref && "standIn" in ref ? ref.standIn : [];
  return new Map(
    ran.map(({ score }) => [
      score.caseId,
      { ...shown(score.output), rules: score.rules ?? [], reasons: score.reasons },
    ]),
  );
}

/** An arm has one eval run for each look of its test, and each case is in one of them. */
async function fromSandbox(
  { projectId, split }: Pick<HarnessRunRow, "projectId" | "split">,
  { experimentId, earlier = [] }: SandboxRef,
  results: readonly CaseResult[],
  { experiments }: Pick<AnswersDeps, "experiments">,
): Promise<ArmAnswers> {
  const looks = await Promise.all(
    [...earlier, experimentId].map(async (id) => {
      const experiment = await experiments.get(projectId, id);
      if (!experiment) return null;
      const [trials, outputs] = await Promise.all([
        experiments.trials(id),
        experiments.outputPreviews(id, OUTPUT_CHARS),
      ]);
      const versions = new Map(
        experiment.caseVersions.map(({ caseId, versionId }) => [caseId, versionId]),
      );
      return {
        versions,
        outputs,
        byVersion: Map.groupBy(trials, ({ caseVersionId }) => caseVersionId),
      };
    }),
  );
  const evalCases = new Map(split?.test.map(({ id, evalCaseId }) => [id, evalCaseId]));
  return new Map(
    results.map(({ caseId, result }) => {
      const evalCaseId = evalCases.get(caseId) ?? "";
      const look = looks.find((one) => one?.versions.has(evalCaseId));
      if (!look) return [caseId, noAnswer(looks.includes(null) ? DELETED : NOT_KEPT)] as const;
      const { outputs } = look;
      const own = look.byVersion.get(look.versions.get(evalCaseId) ?? "") ?? [];
      // The trial that explains the result, as the evaluator chose it.
      const alike = own.filter((trial) => trial.result === result);
      const trial = alike.find(({ id }) => outputs.has(id)) ?? alike[0];
      if (trial) {
        const answer = {
          ...shown(outputs.get(trial.id) ?? null),
          rules: trial.scorers.map(({ name, status, reason }) => ({ name, status, reason })),
          reasons: trial.reason ? [trial.reason] : [],
        };
        return [caseId, answer] as const;
      }
      // The evaluator did not count this trial (`withoutUnread`), but the agent did answer.
      const [other] = own;
      if (!other) return [caseId, noAnswer(NOT_KEPT)] as const;
      const output = outputs.get(other.id) ?? null;
      return [caseId, { ...shown(output), rules: [], reasons: [OTHER_TEXT] }] as const;
    }),
  );
}

function shown(output: string | null): Pick<ArmAnswer, "output" | "missing"> {
  if (!output?.trim()) return { output: null, missing: NO_ANSWER };
  return { output: output.length < OUTPUT_CHARS ? output : `${output}…`, missing: null };
}

function noAnswer(missing: string): ArmAnswer {
  return { output: null, missing, rules: [], reasons: [] };
}

/** The verdict of each rule stays: the reason of a judge can quote what a person wrote. */
function withoutText({ rules }: ArmAnswer): ArmAnswer {
  return { ...noAnswer(NO_CONSENT), rules: rules.map((rule) => ({ ...rule, reason: "" })) };
}
