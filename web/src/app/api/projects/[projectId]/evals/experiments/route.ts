import { withRequestLog } from "@/lib/platform/request-log";
import { consoleExperimentDeps } from "@/lib/views/evals/experiment-deps";
import { handleStartByMember } from "@/lib/views/evals/experiments-api";

/** POST /api/projects/[projectId]/evals/experiments: a member starts an experiment. */
export const POST = withRequestLog(
  async (request: Request, context: { params: Promise<{ projectId: string }> }) =>
    handleStartByMember(request, (await context.params).projectId, consoleExperimentDeps),
);
