import { withRequestLog } from "@/lib/platform/request-log";
import { handleSimulate } from "@/lib/views/repositories/simulators/api";
import { simulateApiDeps } from "@/lib/views/repositories/simulators/wiring";

export const runtime = "nodejs";

/**
 * POST /api/v1/sandbox-runs/[id]/simulate: the answer of one simulated tool call of a running
 * sandbox run, with the run token as the bearer token (`githubRepositories`).
 */
export const POST = withRequestLog(
  async (req: Request, { params }: { params: Promise<{ id: string }> }) =>
    handleSimulate(req, (await params).id, simulateApiDeps()),
);
