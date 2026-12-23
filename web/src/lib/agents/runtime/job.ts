import { getConfig } from "@/config";
import { alertInvestigationRun } from "@/lib/agents/alert-investigations/run";
import { createDrizzleAuditStore } from "@/lib/agents/audit/store";
import {
  ANSWER_AS_CARD_PROMPT,
  countingCardStore,
  ensureAnswerCard,
} from "@/lib/agents/cards/answer";
import { agentModelConfig } from "@/lib/agents/config";
import { recallMemory } from "@/lib/agents/memory/recall";
import { createDrizzleMemoryStore } from "@/lib/agents/memory/store";
import { withOverviewLayoutTools } from "@/lib/agents/overview/layout";
import { overviewRunOf } from "@/lib/agents/overview/run";
import { createDrizzleUiCommandStore } from "@/lib/agents/page/commands";
import { completeAsks } from "@/lib/agents/requests/protocol";
import type { RequestSender } from "@/lib/agents/requests/types";
import { requestDeps } from "@/lib/agents/requests/wiring";
import { createDrizzleRoutineStore } from "@/lib/agents/routines/store";
import { codeChangeOf } from "@/lib/agents/routines/system/code-change";
import { proposalsNeedVisual } from "@/lib/agents/routines/system/definitions";
import {
  endInvestigation,
  withInvestigationBudget,
} from "@/lib/agents/routines/system/investigate";
import { systemTriage } from "@/lib/agents/routines/system/triage";
import type { Routine, RunEvent } from "@/lib/agents/routines/types";
import { slackSyncedCardStore } from "@/lib/agents/slack/synced-store";
import { createDrizzleApprovalStore, waitForApproval } from "@/lib/agents/threads/approvals";
import {
  type AgentRunPayload,
  createDrizzleThreadStore,
  type ThreadStore,
} from "@/lib/agents/threads/store";
import type { AgentThread } from "@/lib/agents/threads/types";
import { cardLimits, withCardTools } from "@/lib/agents/tools/cards";
import { withMemoryTools } from "@/lib/agents/tools/memory";
import { withPageTools } from "@/lib/agents/tools/page";
import { withRequestTools } from "@/lib/agents/tools/requests";
import { withRoutineTools } from "@/lib/agents/tools/routines";
import {
  type AgentToolCall,
  type AgentToolset,
  buildAgentToolset,
} from "@/lib/agents/tools/toolset";
import { agentBudgetGate } from "@/lib/agents/usage/gate";
import { userAgentRunDeps } from "@/lib/agents/user-agent/wiring";
import type { JobRecord } from "@/lib/contracts/registry";
import { ratelBudgetCostFor } from "@/lib/ingest/pricing";
import { type McpAuthContext, toMcpOrganization } from "@/lib/mcp/auth";
import { currentAgentRunTraceId } from "@/lib/platform/agent-run";
import { getDb } from "@/lib/platform/db/client";
import { trackModelCall } from "@/lib/platform/model-call";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { getProjectById } from "@/lib/platform/projects/queries";
import { providersForProject } from "@/lib/platform/provider-routing";
import { INVESTIGATION_AUTHOR } from "@/lib/views/health/issue-judge/investigate";
import { createDrizzleOverviewLayoutStore } from "@/lib/views/overview-layout/adapters/drizzle-store";
import { findDashboardWidget } from "@/lib/views/overview-layout/dashboard-widgets";
import { SETUP_CATALOG } from "@/lib/views/overview-layout/domain/layout";
import { offeredIn } from "@/lib/views/overview-layout/offered";
import { approvalWaitDeps, interactiveRunDeps, latestPage, uiWaitDeps } from "./interactive";
import { aiSdkAgentModel } from "./model";
import { projectAgentSystemPrompt } from "./prompt";
import { type RunDeps, type RunSummary, runAgentTurn } from "./run";

/**
 * The `agent_run` job wired to the database, the configured model and the project agent's
 * identity. `register.ts` runs it in the project's log context and as one agent run, so its model
 * calls are children of one `invoke_agent agent_run` span in Ratel's own project.
 *
 * A routine's run (`routineRunId` in the payload) spends the routine's budget and has its tool
 * classes: without `propose`, it makes no card. A system routine's run triages first. Each run
 * gets the relevant memory items in its prompt, and the memory tools. A member's background ask
 * (`answerAsCard`) is told to end with one card for them, and gets one when it made none. An
 * interactive thread's run (`interactive.ts`) makes only proposal cards, with the setup, and none
 * otherwise; its `act` calls wait for the member's approval in the thread.
 */

/** The most proposal cards one turn of a chat makes. */
const CHAT_MAX_CARDS = 5;

export const NO_MODEL_TEXT =
  "The agent has no model. Set ANTHROPIC_API_KEY, or ANTHROPIC_BACKEND=bedrock, and send the message again.";

export async function agentRunJob(
  job: JobRecord,
  store: ThreadStore = createDrizzleThreadStore(getDb()),
): Promise<RunSummary> {
  // The Claude backend of the project's organization (ADR-0034).
  const config = agentModelConfig(undefined, (await providersForProject(job.projectId)).claude);
  if (!config) return stopWithoutModel(job, store);
  const settings = getConfig().agents;
  const { routine, runId, events } = await routineOf(job);
  // The code change watch names its change on its card, one card per change.
  const change = routine?.systemKey === "code_change_watch" ? codeChangeOf(events) : null;
  const shared = sharedRunDeps(job, config, store, routine?.budgetUsd ?? settings.runBudgetUsd);
  const { threadId, answerAsCard, overview } = job.payload as AgentRunPayload;
  const runThread = await store.getThread(threadId);
  // A User Agent's thread runs as its user (spec 3.2).
  if (runThread?.agent === "user") {
    return runAgentTurn(
      job,
      await userAgentRunDeps(runThread, shared, settings.runBudgetUsd, { routineRun: !!routine }),
    );
  }
  // An alert fire's triage run is tied to the fire's incident (`alertInvestigation`); null otherwise.
  const alertRun =
    routine && runThread
      ? await alertInvestigationRun({
          systemKey: routine.systemKey,
          routineRunId: runId,
          thread: runThread,
          events,
        })
      : null;
  const synced = slackSyncedCardStore(getDb());
  // A member's background ask ends with one card for them (plan decision private-cards).
  const cards = countingCardStore(alertRun ? alertRun.cardStore(synced) : synced);
  // A member who works with the agent on a page gets the answer in the thread, and a change waits
  // for their approval there; with the setup, a change they asked to see is a proposal card.
  const interactive = runThread?.mode === "interactive";
  const approvals = createDrizzleApprovalStore(getDb());
  // An ask through MCP brings no page: the run then gets no page tool and no word of a page.
  const hasPage = interactive && runThread ? (await latestPage(runThread, store)) !== null : false;
  // An ask from the Overview knows the member's cards in view, and replaces them with new ones.
  const onOverview =
    runThread && !interactive ? await overviewRunOf(overview, runThread, cards.store) : null;
  // A change of the member's own Overview is the run's answer too: it needs no card after it.
  const layoutChanges = { count: 0 };
  // A member who works with the agent here may have it arrange their own Overview too, at once,
  // with Undo: the MCP layout operations are a person's, never the agent's.
  const layoutHere = interactive && Boolean(runThread?.privateTo);
  const layoutDeps = (db: ReturnType<typeof getDb>) => ({
    store: () => createDrizzleOverviewLayoutStore(db),
    // The setup's block is offered.
    offered: async (projectId: string) => {
      const project = await getProjectById(projectId);
      return project ? offeredIn(project, { setup: true }) : SETUP_CATALOG;
    },
    dashboardWidget: findDashboardWidget,
  });
  const deps: RunDeps = {
    ...shared,
    ...(interactive
      ? interactiveRunDeps(shared, approvals, { page: hasPage, proposals: layoutHere })
      : {}),
    ...(answerAsCard && !interactive
      ? {
          systemPrompt: (memoryBlock: string) =>
            `${projectAgentSystemPrompt(memoryBlock)}\n${onOverview?.prompt ?? ANSWER_AS_CARD_PROMPT}`,
          onFinish: async (thread, outcome) => {
            await shared.onFinish?.(thread, outcome);
            await ensureAnswerCard(thread, outcome, {
              store: cards.store,
              made: cards.made() + layoutChanges.count,
              now: new Date(),
            });
          },
        }
      : {}),
    toolset: async (thread) => {
      const db = getDb();
      const audit = createDrizzleAuditStore(db);
      const memory = createDrizzleMemoryStore(db);
      // In an interactive thread an `act` call waits for the member's approval in the thread.
      const awaitApproval = (call: AgentToolCall) =>
        waitForApproval(
          { operationId: call.operationId, args: call.args },
          approvalWaitDeps(thread, job.id, store, approvals, (id, args) =>
            toolset.redactArgs(id, args),
          ),
        );
      const toolset: AgentToolset = await buildAgentToolset({
        auth: await projectAgentAuth(thread.projectId, thread.id),
        ...(interactive ? { awaitApproval } : {}),
      });
      const withRoutines = withRoutineTools(toolset, {
        thread,
        threads: store,
        ...(interactive ? { awaitApproval } : {}),
        routines: {
          store: createDrizzleRoutineStore(db),
          audit,
          defaultBudgetUsd: settings.runBudgetUsd,
          now: () => new Date(),
        },
      });
      const withMemory = withMemoryTools(withRoutines, {
        thread,
        threads: store,
        store: memory,
        audit,
        now: () => new Date(),
      });
      // It reaches a member through their own agent (spec 3.3).
      const base = withRequestTools(
        withMemory,
        { thread, sender: () => projectAgentSender(thread, store), deps: requestDeps(db) },
        "project",
      );
      // It works on the member's page, with no card. The page tools are there only when the
      // member's message brought a page (`withPageTools`).
      if (interactive) {
        // With the setup, a change the member asks to see is a card they accept in the chat. They
        // asked for it: no daily cap or minimum severity holds it back, and a run makes a few.
        const here = layoutHere
          ? withCardTools(
              withOverviewLayoutTools(base, {
                thread,
                changes: layoutChanges,
                deps: layoutDeps(db),
              }),
              {
                thread,
                store: cards.store,
                limits: cardLimits(settings, { asked: true }),
                memory,
                proposeOnly: true,
                maxCards: CHAT_MAX_CARDS,
              },
            )
          : base;
        return withPageTools(here, {
          thread,
          runJobId: job.id,
          store: createDrizzleUiCommandStore(db),
          wait: uiWaitDeps(thread, store),
          latestPage: () => latestPage(thread, store),
          awaitApproval,
        });
      }
      if (routine && !routine.toolClasses.includes("propose")) return base;
      // An ask from the Overview rearranges the member's own layout at once; they Undo it.
      const withLayout = onOverview?.layout
        ? // An ask from the Overview.
          withOverviewLayoutTools(base, { thread, changes: layoutChanges, deps: layoutDeps(db) })
        : base;
      return withCardTools(withLayout, {
        thread,
        // A new card goes to the project's Slack channel at once (a private one never does).
        store: cards.store,
        // A member's question answered as a card: the routines' daily cap does not apply.
        limits: cardLimits(settings, { asked: answerAsCard === true }),
        requireVisual: proposalsNeedVisual(routine),
        memory,
        ...(change ? { change: { headline: change.headline, dedupeKey: change.dedupeKey } } : {}),
        ...(onOverview
          ? { replaceable: onOverview.replaceable, maxCards: onOverview.maxCards }
          : {}),
      });
    },
    // A system routine triages first: the cheap model, or no model when all is well.
    // The relevant memory of the project and of the member the run talks to (spec 7).
    recall: ({ thread, userId, query }) =>
      recallMemory(createDrizzleMemoryStore(getDb()), {
        projectId: thread.projectId,
        userId,
        query,
        now: new Date(),
      }),
    ...(routine?.systemKey
      ? { triage: () => systemTriage(routine, getDb(), new Date(), events) }
      : {}),
  };
  // The incident keeps how the run ended, after the run's own end hooks.
  if (alertRun) {
    const onFinish = deps.onFinish;
    deps.onFinish = async (thread, outcome) => {
      try {
        await onFinish?.(thread, outcome);
      } finally {
        await alertRun.finish(outcome);
      }
    };
  }
  // An investigation or sweep is told, in its tool results, to record before its budget ends.
  if (runThread?.createdBy === INVESTIGATION_AUTHOR) {
    const toolsetOf = deps.toolset;
    deps.toolset = async (thread) =>
      withInvestigationBudget(await toolsetOf(thread), {
        threadId: thread.id,
        budgetUsd: shared.budgetUsd,
        maxSteps: shared.maxSteps,
      });
  }
  return runAgentTurn(job, deps);
}

/** What every run shares: the store, the model, the budget, the metering and the hooks. */
export type SharedRunDeps = Omit<RunDeps, "toolset">;

function sharedRunDeps(
  job: JobRecord,
  config: NonNullable<ReturnType<typeof agentModelConfig>>,
  store: ThreadStore,
  budgetUsd: number,
): SharedRunDeps {
  return {
    store,
    model: aiSdkAgentModel(config),
    models: { cheap: config.cheapModel, strong: config.strongModel },
    budgetUsd,
    maxSteps: getConfig().agents.runMaxSteps,
    price: (model, usage) =>
      ratelBudgetCostFor(model, {
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        cached_tokens: usage.cachedTokens,
      }) ?? 0,
    track: (model, call) =>
      trackModelCall(
        {
          provider: "anthropic",
          model,
          feature: "project_agent",
          payer: "ratel",
          projectId: job.projectId,
          backend:
            config.provider !== "bedrock" ? "api" : config.area === "us" ? "bedrock-us" : "bedrock",
        },
        call,
        (result) => result.usage,
      ),
    traceId: currentAgentRunTraceId,
    // The edition's caps, before each model call; the open-source edition always allows.
    beforeModelCall: agentBudgetGate(),
    // A thread that another agent's request opened sends its answer back (spec 3.3).
    onFinish: async (thread, outcome) => {
      await completeAsks(thread, outcome, requestDeps());
      // An investigation thread that ended without its finding is stored unclear.
      if (thread.createdBy === INVESTIGATION_AUTHOR) await endInvestigation(thread.id);
    },
  };
}

/** The Project Agent as a request's sender: its project, and the member whose message it answers. */
async function projectAgentSender(thread: AgentThread, store: ThreadStore): Promise<RequestSender> {
  const project = await getProjectById(thread.projectId);
  const member = (await store.listMessages(thread.id)).findLast(
    (message) =>
      message.author === "human" &&
      message.authorId !== null &&
      message.runJobId === thread.runJobId,
  );
  return {
    agent: "project",
    projectId: thread.projectId,
    organizationId: thread.organizationId,
    name: `The agent of ${project?.name ?? "a project"}`,
    actingUserId: member?.authorId ?? null,
  };
}

/** The routine of a run's job, its run, and the events it received (none for a chat run). */
async function routineOf(
  job: JobRecord,
): Promise<{ routine: Routine | null; runId: string | null; events: RunEvent[] }> {
  if (!(job.payload as AgentRunPayload | null)?.routineRunId) {
    return { routine: null, runId: null, events: [] };
  }
  const run = await createDrizzleRoutineStore(getDb()).getRunByJob(job.id);
  return { routine: run?.routine ?? null, runId: run?.runId ?? null, events: run?.events ?? [] };
}

/** The project's agent, as the MCP operations see it: the project's service identity. */
export async function projectAgentAuth(
  projectId: string,
  threadId?: string,
): Promise<McpAuthContext> {
  return {
    kind: "project-agent",
    projectId,
    organization: toMcpOrganization(await getOrganizationByProjectId(projectId)),
    ...(threadId ? { threadId } : {}),
  };
}

async function stopWithoutModel(job: JobRecord, store: ThreadStore): Promise<RunSummary> {
  const { threadId } = job.payload as { threadId: string };
  const thread = await store.getThread(threadId);
  if (thread?.runJobId === job.id) {
    await store.takeNewMessages(threadId, job.id);
    await store.appendMessage({
      threadId,
      projectId: job.projectId,
      author: "system",
      parts: [{ type: "text", text: NO_MODEL_TEXT }],
      runJobId: job.id,
    });
    await store.finishRun(threadId, job.id, { status: "stopped", error: NO_MODEL_TEXT });
  }
  return { status: "stopped", steps: 0, modelCalls: 0, costUsd: 0 };
}
