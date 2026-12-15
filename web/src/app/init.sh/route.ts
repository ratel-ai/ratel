import { connection } from "next/server";
import { renderInitScript } from "@/lib/console/connect/init-script";
import { BASE_URL } from "@/lib/platform/app-config";
import { withRequestLog } from "@/lib/platform/request-log";

/**
 * GET /init.sh: `ratel connect` in POSIX sh and curl, for a machine without Node. Public: it holds no secret, and names this install's own origin.
 *
 *   curl -fsSL <origin>/init.sh | sh -s -- RC-XXXXXXXX
 */
export const GET = withRequestLog(async (_request: Request) => {
  // Read at request time: BASE_URL is the running deployment's, not the build's.
  await connection();
  return new Response(renderInitScript(BASE_URL), {
    headers: {
      "content-type": "text/x-shellscript; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
});
