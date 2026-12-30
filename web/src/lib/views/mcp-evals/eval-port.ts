import type { McpServerPort } from "../evals/experiments";
import type { SandboxRun } from "../sandboxes";
import { type McpEvalDeps, OPERATOR_STEP, planRun, workOf } from "./service";

/**
 * The runs of evals on MCP servers (`evals/experiments.ts`): a trial is a run of `sandbox_runs`, as
 * a trial of a sandbox is. The plan is made again for each trial, so a host that nobody permits any
 * more, or a removed secret, stops the next one.
 */
export function mcpServerPort(deps: () => McpEvalDeps): McpServerPort {
  return {
    async runtime(subject, target, asked) {
      const { agent } = deps();
      const problem = target.kind === "mcp_task" ? await agent.problem(subject) : null;
      if (problem) {
        const server = { id: target.serverId, personStep: OPERATOR_STEP };
        return { ok: false, reason: "not_ready", message: problem, server };
      }
      const plan = await planRun(subject.projectId, target.serverId, asked, deps());
      if (plan.ok) return { ok: true, version: plan.version };
      const reason = plan.reason === "not_found" ? "not_found" : "not_ready";
      return {
        ok: false,
        reason,
        message: plan.message,
        server: { id: target.serverId, personStep: plan.personStep ?? null },
      };
    },
    mayUseTraces: (projectId) => deps().traceConsent(projectId),
    hasTraceRows: (projectId, versionIds) => deps().hasTraceRows(projectId, versionIds),
    runs: (target) => ({
      async startRun(versionId, input, options) {
        const { startRun, ...rest } = deps();
        const plan = await planRun(options.projectId, target.serverId, versionId, {
          ...rest,
          startRun,
        });
        if (!plan.ok) return { ok: false, reason: "not_ready", message: plan.message };
        const work = workOf(target.kind, input, plan.profile, options, rest);
        return startRun(versionId, input, { ...options, program: await plan.program(work) });
      },
      async getRun(projectId, runId) {
        const run = await deps().getRun(projectId, runId);
        return run && withoutTrace(run);
      },
    }),
  };
}

/** The run of a server sends no trace to Ratel, so its trial links to none. */
function withoutTrace(run: SandboxRun): SandboxRun {
  return { ...run, traceId: null, result: run.result && { ...run.result, traceId: "" } };
}
