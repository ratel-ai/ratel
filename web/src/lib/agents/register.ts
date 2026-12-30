import { alertInvestigationsStep } from "@/lib/agents/alert-investigations/step";
import { agentsCanRun, onlyWhenAgentsCanRun } from "@/lib/agents/drain-gate";
import { eventsCollectStep, eventsPruneStep } from "@/lib/agents/events/collect";
import { routinesDueStep, routinesTriggeredStep } from "@/lib/agents/routines/due";
import { systemRoutinesInstallStep } from "@/lib/agents/routines/system/install";
import { agentRunJob } from "@/lib/agents/runtime/job";
import {
  AGENT_RUN_JOB,
  type AgentRunPayload,
  createDrizzleThreadStore,
} from "@/lib/agents/threads/store";
import type { DrainStep, Registration } from "@/lib/contracts/registry";
import { JOB_ASKS, jobAskFor } from "@/lib/jobs/job-ask";
import { inProjectLogContext } from "@/lib/jobs/project-context";
import { getDb } from "@/lib/platform/db/client";

/** A run whose heartbeat is this recent is alive, however long it has run: the reaper spares it. */
export const RUN_HEARTBEAT_MS = 3 * 60_000;

/**
 * The agents' registration (ADR-0016): the `agent_run` job, in its project's log context and as
 * one agent run (`invoke_agent agent_run`), the running threads' heartbeats for the reaper, and
 * the drain steps: install the system routines, collect the events into the outbox, start the
 * routines that are due and those whose triggers matched, and prune old events. While the
 * deployment has no model, the steps and the heartbeats return before any database read
 * (`drain-gate.ts`).
 */
let drainStepsBuilt: DrainStep[] | undefined;

export const agentsRegistration: Registration = {
  jobs: {
    [AGENT_RUN_JOB]: inProjectLogContext(jobAskFor<AgentRunPayload>(JOB_ASKS.agent_run), (job) =>
      agentRunJob(job),
    ),
  },
  // Built on first read, not at load: the step modules import the composition registry, which
  // imports this file, so building them here would run code of a module still loading.
  get drainSteps() {
    drainStepsBuilt ??= onlyWhenAgentsCanRun([
      systemRoutinesInstallStep(),
      eventsCollectStep(),
      routinesDueStep(),
      routinesTriggeredStep(),
      eventsPruneStep(),
      // Behind `alertInvestigation`: an incident's investigation and its Slack reply.
      alertInvestigationsStep(),
    ]);
    return drainStepsBuilt;
  },
  liveJobs: async () =>
    agentsCanRun()
      ? createDrizzleThreadStore(getDb()).liveRunJobIds(new Date(Date.now() - RUN_HEARTBEAT_MS))
      : [],
};
