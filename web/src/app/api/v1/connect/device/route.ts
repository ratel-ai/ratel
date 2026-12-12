import { handleDeviceRequest } from "@/lib/console/connect/handlers";
import { connectRouteDeps } from "@/lib/console/connect/wiring";
import { withRequestLog } from "@/lib/platform/request-log";

/**
 * POST /api/v1/connect/device `{client, host}`: starts the device flow of `ratel connect` (RFC
 * 8628); a person approves it on /connect. See `lib/console/connect/handlers.ts`.
 */
export const POST = withRequestLog((request: Request) =>
  handleDeviceRequest(request, connectRouteDeps()),
);
