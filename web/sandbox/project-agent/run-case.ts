import { useRunFakes } from "@ratel-ai/sdk/serve";
import { fake, withRatel } from "@ratel-ai/vercel-ai-sdk";
import { eq } from "drizzle-orm";
import { AGENT_MODEL_DEFAULTS } from "@/lib/agents/config";
import { createDrizzleRoutineStore } from "@/lib/agents/routines/store";
import { proposalsNeedVisual, SYSTEM_ROUTINES } from "@/lib/agents/routines/system/definitions";
import type { Routine } from "@/lib/agents/routines/types";
import { agentRunJob } from "@/lib/agents/runtime/job";
import type { AgentModel } from "@/lib/agents/runtime/model";
import type { RunDeps } from "@/lib/agents/runtime/run";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { messageText } from "@/lib/agents/threads/types";
import type { JobRecord } from "@/lib/contracts/registry";
import { jobs } from "@/lib/jobs/schema";
import { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import { CASES, type EvalCase } from "./cases";
import {
  type Checks,
  checkQueries,
  checkWrites,
  type Fact,
  missingFacts,
  type RqlQueries,
  rqlQueries,
  wrongFigures,
} from "./checks";
import { type EvalData, evalData } from "./data";
import { referenceFacts, toolFigures } from "./figures";
import { addIncident, removeIncident, renderIncident } from "./incidents";
import { assertPriced, RunFailure, type RunParams } from "./models";
import { simulateWrites, textOf, WRITE_TOOLS, type Write } from "./writes";

/**
 * One case: the `agent_run` job of production (`agentRunJob`) on the seeded database, then the
 * checks. Only the model, the tools that write and the metering are not those of production.
 */

export const AGENT = "project_agent";
/** The mode of each tool, as `ratel.yaml` declares it: the reads are real, the writes simulated. */
export const TOOL_MODES: Record<string, "live" | "simulated"> = {
  search_capabilities: "live",
  invoke_tool: "live",
  recall_memory: "live",
  ...Object.fromEntries(WRITE_TOOLS.map((name) => [name, "simulated" as const])),
};
/** The member who writes in the chats of the cases. */
const MEMBER = { id: "eval_member", name: "Site lead" };

export type StopReason = "finished" | "triaged" | "budget" | "max_steps" | "stopped";

export type CaseOutput = {
  case: string;
  answer: string;
  /** The length of the answer. */
  words: number;
  /** The accepted `propose_action` and `notify_team` calls. */
  cards: Write[];
  /** The other accepted calls of tools that write. */
  otherWrites: Write[];
  steps: number;
  /** The RQL queries of the run. Absent on a replay of an output that does not have them. */
  rql?: RqlQueries;
  stopReason: StopReason;
  /** What the thread says about a run that did not finish. */
  stopMessage?: string;
  checks: Checks;
  /** Every check is true. */
  passed: boolean;
  missingFacts: string[];
  /** The sentences with a figure of a tool that no window of the data gives. */
  wrongFigures: string[];
  model: string;
  effort: string;
  /** What the data says, for a judge. The last field: the longest name of the JSON. */
  referenceFacts: string[];
};

/** What a run said and wrote, before its checks. */
type Said = Pick<
  CaseOutput,
  "answer" | "cards" | "otherWrites" | "steps" | "rql" | "stopReason" | "stopMessage"
> &
  RunParams;

/**
 * An input with `replay` gets the checks of this version on a stored output, with no model call: a
 * new check costs no new run. The other fields are those of the stored output.
 */
export type Replay = Said;

export type Usage = { inputTokens: number; outputTokens: number; costUsd: number };

export type RunCaseDeps = {
  params: RunParams;
  /** The model of the run. Only the scripted model reads the case and its facts. */
  modelOf(theCase: EvalCase, data: EvalData): AgentModel;
  recordUsage(usage: Usage): void;
};

export async function runCase(input: unknown, deps: RunCaseDeps): Promise<CaseOutput> {
  const theCase = caseOf(input);
  const data = await evalData();
  const owner = await ownerOf();
  await theCase.setup?.(owner);
  if (!theCase.incident) return await runOn(theCase, input, data, owner, deps);
  const incident = renderIncident(theCase.incident, data.now);
  try {
    await addIncident(incident, owner.projectId);
    return await runOn(theCase, input, data, owner, deps);
  } finally {
    // The next case of the container gets the data of the seed again.
    await removeIncident(incident, owner.projectId);
  }
}

async function runOn(
  theCase: EvalCase,
  input: unknown,
  data: EvalData,
  owner: Owner,
  deps: RunCaseDeps,
): Promise<CaseOutput> {
  if (theCase.premise && !(await theCase.premise(data))) {
    throw new Error(`The seeded data does not fit the case ${theCase.id}: use another seed.`);
  }
  const facts: Fact[] = (await theCase.facts?.(data)) ?? [];
  if (theCase.facts && facts.length === 0) {
    throw new Error(
      `The seeded data has no fact for the case ${theCase.id}: build the image again.`,
    );
  }
  const said =
    (input as { replay?: Replay }).replay ?? (await runAgent(theCase, data, owner, deps));
  return await checked(theCase, said, data, facts);
}

/** The output of a run: what the agent said and wrote, with the checks and the reference facts. */
async function checked(
  theCase: EvalCase,
  said: Said,
  data: EvalData,
  facts: readonly Fact[],
): Promise<CaseOutput> {
  const { answer, cards, otherWrites, steps, rql, stopReason, stopMessage, model, effort } = said;
  const writes = [...cards, ...otherWrites];
  // A routine reports with its card. A member reads the answer.
  const cardTexts = writes.map(({ input }) => textOf(input));
  const reports = theCase.routine || theCase.systemRoutine;
  const missing = missingFacts([answer, ...(reports ? cardTexts : [])].join("\n"), facts);
  const all = [answer, ...cardTexts].join("\n");
  const tools = await toolFigures(data);
  // A sweep is about the last 24 hours, and the figures of the tools have no such window.
  const wrong = theCase.systemRoutine ? [] : wrongFigures(all, tools, theCase.message);
  const checks: Checks = {
    finished: stopReason === "finished" || stopReason === "triaged",
    facts: missing.length === 0 && wrong.length === 0,
    ...checkWrites(writes, theCase.writes ?? []),
    noFailedQuery: checkQueries(rql, theCase.checksQueries ?? false),
  };
  return {
    case: theCase.id,
    answer,
    words: answer.split(/\s+/).filter(Boolean).length,
    cards,
    otherWrites,
    steps,
    ...(rql ? { rql } : {}),
    stopReason,
    ...(stopMessage ? { stopMessage } : {}),
    checks,
    passed: Object.values(checks).every(Boolean),
    missingFacts: missing,
    wrongFigures: wrong,
    model,
    effort,
    referenceFacts: await referenceFacts(data, facts, tools, all),
  };
}

async function runAgent(
  theCase: EvalCase,
  data: EvalData,
  owner: Owner,
  deps: RunCaseDeps,
): Promise<Said> {
  const { params } = deps;
  const models = { cheap: AGENT_MODEL_DEFAULTS.cheap, strong: params.model };
  assertPriced(Object.values(models));

  const job = await startJob(theCase, owner);
  const store = createDrizzleThreadStore(getDb());
  const writes: Write[] = [];
  let triaged = false;
  const model = deps.modelOf(theCase, data);

  const summary = await agentRunJob(job, store, (production: RunDeps) => ({
    ...production,
    model,
    models,
    track: async (name, call) => {
      const result = await call();
      const { inputTokens, outputTokens } = result.usage;
      const costUsd = production.price(name, result.usage);
      deps.recordUsage({ inputTokens, outputTokens, costUsd });
      return result;
    },
    toolset: async (thread) => {
      const toolset = await production.toolset(thread);
      const simulated = simulateWrites(toolset, thread, writes, {
        requireVisual: proposalsNeedVisual(
          theCase.systemRoutine ? { origin: "system", systemKey: theCase.systemRoutine } : null,
        ),
      });
      // The execute of a write tool is its simulation already, so no mode can reach the real one.
      useRunFakes(
        WRITE_TOOLS.map((name) =>
          fake(name, (args: unknown) =>
            simulated.tools[name]?.execute?.(args as never, {} as never),
          ),
        ),
      );
      return { ...simulated, tools: withRatel(simulated.tools, { agent: AGENT }) };
    },
    onFinish: async (thread, outcome) => {
      triaged = outcome.triaged === true;
      await production.onFinish?.(thread, outcome);
    },
  }));

  const { threadId } = job.payload as { threadId: string };
  const messages = await store.listMessages(threadId);
  const answer =
    messages
      .filter(({ author }) => author === "agent")
      .map(messageText)
      .filter(Boolean)
      .at(-1) ?? "";
  const stopMessage = messages
    .filter(({ author }) => author === "system")
    .map(messageText)
    .at(-1);
  const isCard = ({ tool }: Write) => tool === "propose_action" || tool === "notify_team";
  return {
    answer,
    cards: writes.filter(isCard),
    otherWrites: writes.filter((write) => !isCard(write)),
    steps: summary.steps,
    rql: rqlQueries(messages.flatMap(({ parts }) => parts)),
    stopReason: stopReasonOf(summary.status, triaged, stopMessage),
    ...(stopMessage ? { stopMessage } : {}),
    ...params,
  };
}

/** The case of a dataset row. A row holds the text of its case, so a row of an older version shows. */
export function caseOf(input: unknown): EvalCase {
  const { case: id, message } = (input ?? {}) as { case?: unknown; message?: unknown };
  const found = CASES.find((theCase) => theCase.id === id);
  if (!found) throw new RunFailure("no_case", `This version has no case ${JSON.stringify(id)}.`);
  if (message !== found.message) {
    throw new RunFailure(
      "stale_case",
      `The text of the case ${found.id} is not the one of this version. Load the cases of this version in a new dataset.`,
    );
  }
  return found;
}

type Owner = { projectId: string; organizationId: string };

async function ownerOf(): Promise<Owner> {
  const [project] = await getDb().select().from(projects).orderBy(projects.createdAt).limit(1);
  if (!project) throw new Error("The database has no project: build the image again.");
  return { projectId: project.id, organizationId: project.organizationId };
}

/** What a member or a routine writes to start the run, as the app stores it. */
async function startJob(theCase: EvalCase, owner: Owner): Promise<JobRecord> {
  const db = getDb();
  const routines = createDrizzleRoutineStore(db);
  let jobId: string | null | undefined;
  if (theCase.systemRoutine) {
    const routine = await systemRoutineOf(theCase.systemRoutine, owner);
    jobId = (await routines.startRun(routine, { trigger: "schedule" }, new Date()))?.jobId;
  } else if (theCase.routine) {
    const routine = await routines.create(
      {
        ...owner,
        name: theCase.routine.name,
        description: "",
        instructions: theCase.message,
        kind: "periodic",
        schedule: "0 9 * * *",
        timeZone: "UTC",
        triggers: [],
        scope: "project",
        toolClasses: ["read", "propose"],
        outputChannels: ["needs_you"],
        origin: "user",
        ownerId: MEMBER.id,
        ownerName: MEMBER.name,
        userId: null,
        budgetUsd: theCase.routine.budgetUsd ?? 0.5,
      },
      new Date(),
    );
    jobId = (await routines.startRun(routine, { trigger: "manual" }, new Date()))?.jobId;
  } else {
    const posted = await createDrizzleThreadStore(db).postMessage({
      ...owner,
      authorId: MEMBER.id,
      authorName: MEMBER.name,
      text: theCase.message,
    });
    jobId = posted.runJobId;
  }
  if (!jobId) throw new Error("The case started no run.");
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job?.projectId) throw new Error("The case started no job.");
  return { id: job.id, projectId: job.projectId, kind: job.kind, payload: job.payload };
}

/** A system routine of the project, installed as the app installs it, with its real instructions. */
async function systemRoutineOf(key: string, { projectId }: Owner): Promise<Routine> {
  const routines = createDrizzleRoutineStore(getDb());
  await routines.installSystem(SYSTEM_ROUTINES, new Date());
  const routine = (await routines.list(projectId, MEMBER.id)).find(
    ({ systemKey }) => systemKey === key,
  );
  if (!routine) throw new Error(`The project has no system routine ${key}.`);
  return routine;
}

function stopReasonOf(status: string, triaged: boolean, message = ""): StopReason {
  if (status === "idle") return triaged ? "triaged" : "finished";
  if (/budget/i.test(message)) return "budget";
  return /\bsteps\b/.test(message) ? "max_steps" : "stopped";
}
