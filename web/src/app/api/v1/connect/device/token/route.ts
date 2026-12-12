import { handleDeviceTokenRequest } from "@/lib/console/connect/handlers";
import { connectRouteDeps } from "@/lib/console/connect/wiring";
import { withRequestLog } from "@/lib/platform/request-log";

/**
 * POST /api/v1/connect/device/token `{deviceCode}`: 428 while pending, 403 denied, 410 expired or
 * used, 200 with the ingest key once approved. See `lib/console/connect/handlers.ts`.
 */
export const POST = withRequestLog((request: Request) =>
  handleDeviceTokenRequest(request, connectRouteDeps()),
);
