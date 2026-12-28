import type { Registration } from "@/lib/contracts/registry";
import { JOB_ASKS, jobAskFor, type NoPayload } from "@/lib/jobs/job-ask";
import { inProjectLogContext } from "@/lib/jobs/project-context";
import { providersForProject } from "@/lib/platform/provider-routing";
import { runIntentEngine } from "./job";
import { enqueueDueIntentEngineRuns, expireIntentEngineClusters } from "./jobs";

/**
 * The intent engine's registration: the `cluster_intents` job (a project's new asks
 * clustered, levelled and, with a model key, named), the drain's safety-net enqueue of it,
 * and the retention step that forgets level-0 clusters whose last ask is older than event
 * retention. The step results keep upstream's heartbeat keys.
 */
export const intentEngineRegistration: Registration = {
  // In the project's log context, so `model_call` lines carry the project and organization.
  jobs: {
    cluster_intents: inProjectLogContext(
      jobAskFor<NoPayload>(JOB_ASKS.cluster_intents),
      async (job) => runIntentEngine(job.projectId, {}, await providersForProject(job.projectId)),
    ),
  },
  drainSteps: [
    {
      name: "intent_engine_enqueue",
      phase: "before",
      run: async () => ({
        intentEngineRunsEnqueued: (await enqueueDueIntentEngineRuns()).enqueued,
      }),
    },
    {
      name: "intent_engine_expire",
      phase: "after",
      retentionOnly: true,
      run: async () => ({ intentEngineClustersExpired: await expireIntentEngineClusters() }),
    },
  ],
};
