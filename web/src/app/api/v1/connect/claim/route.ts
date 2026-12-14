import { handleClaimRequest } from "@/lib/console/connect/handlers";
import { connectRouteDeps } from "@/lib/console/connect/wiring";
import { withRequestLog } from "@/lib/platform/request-log";

/**
 * POST /api/v1/connect/claim `{code}`: a single-use connect code for its project's ingest key
 * (`ratel connect`, the `agentConnect` switch). See `lib/console/connect/handlers.ts`.
 */
export const POST = withRequestLog((request: Request) =>
  handleClaimRequest(request, connectRouteDeps()),
);
