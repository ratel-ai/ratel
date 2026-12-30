import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getPrompt, listPrompts } from "@/lib/catalog/agent-config/queries";
import { promptVersions } from "@/lib/catalog/agent-config/schema";
import type { UsageSubject } from "@/lib/contracts/usage-limits";
import { copiedPromptOf } from "./live-texts";
import { checkFunds, type RoundFunds } from "./month-budget";
import {
  getHarnessRun,
  type HarnessDb,
  insertHarnessRun,
  listOpenRunsOf,
  livePlaybookOf,
} from "./queries";
import { methodOf, partOfRun } from "./run-part";
import type { HarnessRunRow } from "./schema";
import type { CandidateKind } from "./types";

/**
 * Starts a harness run (ADR-0039): it keeps the row and queues its job, and pays for nothing yet. A
 * person chooses the part, and the run keeps what is live now: the other part stays like that.
 */

export type StartHarnessRun = {
  subject: UsageSubject;
  /** What the run improves. A person chooses it: nothing here picks one for them. */
  part: CandidateKind;
  /**
   * The Catalog prompt of the agent: a prompt run improves it, and a playbook run tests the lessons
   * on top of it. Absent: the prompt is only in the code of the agent. A playbook run then takes the
   * one live prompt of the project, when it has exactly one.
   */
  promptId?: string;
  /** The eval that scores, by name or id. Absent: the one that covers the prompt. */
  evalName?: string;
  seed?: string;
  /** An earlier run of the project: this run uses its split, so their results compare. */
  splitFrom?: string;
  /** Refuses when the cost of an answer is not known: no person looks at a round that Ratel starts. */
  needsKnownCost?: boolean;
  startedBy: string;
};

export type StartHarnessDeps = {
  db: HarnessDb;
  enabled: (projectId: string) => Promise<boolean>;
  queue: (projectId: string, runId: string) => Promise<unknown>;
  /** The edition's word and the monthly limit. */
  funds: RoundFunds;
};

export type StartHarnessResult =
  | { ok: true; run: HarnessRunRow }
  | {
      ok: false;
      code:
        | "off"
        | "not_found"
        | "no_split"
        | "already_running"
        | "not_allowed"
        | "over_month"
        | "unknown_cost";
      message: string;
    };

export async function startHarnessRun(
  input: StartHarnessRun,
  deps: StartHarnessDeps,
): Promise<StartHarnessResult> {
  const { projectId, organizationId } = input.subject;
  if (!(await deps.enabled(projectId)))
    return refused("off", "Harness is not on for this project.");
  const { part } = input;
  const promptId =
    input.promptId ?? (part === "playbook" ? await onlyPrompt(input, deps.db) : null);
  const base = promptId ? await publishedPrompt(projectId, promptId, deps.db) : null;
  if (input.promptId && !base) return refused("not_found", "There is no such prompt.");
  if (input.splitFrom) {
    const earlier = await getHarnessRun(projectId, input.splitFrom, deps.db);
    if (!earlier?.split || earlier.kind !== "training")
      return refused("no_split", "The earlier run has no split to use.");
  }
  const open = (await listOpenRunsOf(projectId, deps.db)).find(
    (one) =>
      // The playbook goes with each prompt of the project, so its run stands alone.
      part === "playbook" ||
      partOfRun(one) !== "prompt" ||
      one.promptId === (base?.promptId ?? null),
  );
  if (open) {
    return refused(
      "already_running",
      `${openRunText(open)} Wait for its end: two runs at the same time would hide which one helped.`,
    );
  }
  const funds = await checkFunds(input.subject, part, deps.db, deps.funds);
  if (!funds.ok) return funds;
  if (input.needsKnownCost && !funds.known) {
    return refused(
      "unknown_cost",
      "The newest traces have no cost, so Ratel cannot say what a round costs at most. Start it by hand, or send the cost of the model calls.",
    );
  }
  const playbook = await livePlaybookOf(projectId, deps.db);
  const copied = await copiedPromptOf(
    projectId,
    base && { id: base.promptId, version: base.baseVersion },
    deps.db,
  );
  const run = await insertHarnessRun(
    {
      projectId,
      organizationId,
      ...(base ?? { baseText: "" }),
      ...(copied ? { baseText: copied.text } : {}),
      part,
      methods: [methodOf(part)],
      basePlaybook: playbook?.playbook ?? null,
      basePlaybookVersion: playbook?.version ?? null,
      seed: input.seed ?? randomUUID(),
      askedEval: input.evalName ?? null,
      splitFrom: input.splitFrom ?? null,
      startedBy: input.startedBy,
    },
    deps.db,
  );
  // The drain step queues it too, so a failure here only delays the run.
  await deps.queue(projectId, run.id);
  return { ok: true, run };
}

/** What an open run does, so a person knows what to wait for. */
export function openRunText(open: HarnessRunRow): string {
  return open.kind === "measurement"
    ? "A measurement of both parts goes on."
    : `A run of the ${partOfRun(open) ?? "agent"} goes on.`;
}

/** The live prompt of a project that has one and no more. */
async function onlyPrompt({ subject }: StartHarnessRun, db: HarnessDb): Promise<string | null> {
  const live = await listPrompts(subject.projectId, { status: "published" }, db);
  return live.length === 1 ? (live[0]?.id ?? null) : null;
}

/** The live version of a prompt, as the columns of a run. */
export async function publishedPrompt(projectId: string, promptId: string, db: HarnessDb) {
  const prompt = await getPrompt(projectId, promptId, db);
  if (!prompt || prompt.status === "archived") return null;
  const [version] = await db
    .select()
    .from(promptVersions)
    .where(and(eq(promptVersions.promptId, prompt.id), eq(promptVersions.version, prompt.version)));
  if (!version) return null;
  return {
    promptId: prompt.id,
    promptName: prompt.name,
    baseVersionId: version.id,
    baseVersion: prompt.version,
    baseText: version.text,
  };
}

function refused(code: Extract<StartHarnessResult, { ok: false }>["code"], message: string) {
  return { ok: false as const, code, message };
}
