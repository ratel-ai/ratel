import { BEARER_ROUTE_SCOPES } from "@/lib/platform/api-keys/routes";
import { withRequestLog } from "@/lib/platform/request-log";
import { keyRunsDeps } from "@/lib/views/evals/key-deps";
import { handleSetupGuideByKey } from "@/lib/views/evals/runs-api";

export const runtime = "nodejs";

/**
 * GET /api/v1/evals/setup-guide: the steps that set up evals for an agent, as Markdown. With
 * `?skill=ratel-lift`, the lift skill file that `ratel init` writes.
 */
export const GET = withRequestLog(async (req: Request) =>
  handleSetupGuideByKey(
    keyRunsDeps(req, BEARER_ROUTE_SCOPES["GET /api/v1/evals/setup-guide"]),
    new URL(req.url).searchParams.get("skill"),
  ),
);
