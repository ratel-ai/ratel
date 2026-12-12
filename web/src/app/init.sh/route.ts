import { connection } from "next/server";
import { renderInitScript } from "@/lib/console/connect/init-script";
import { BASE_URL } from "@/lib/platform/app-config";
import { featureOffForAll } from "@/lib/platform/experimental-features";
import { withRequestLog } from "@/lib/platform/request-log";

/**
 * GET /init.sh: `ratel connect` in POSIX sh and curl, for a machine without Node (the
 * `agentConnect` switch). Public: it holds no secret, and names this install's own origin.
 *
 *   curl -fsSL <origin>/init.sh | sh -s -- RC-XXXXXXXX
 */
export const GET = withRequestLog(async (_request: Request) => {
  // Read at request time: the switch and BASE_URL are the running deployment's, not the build's.
  await connection();
  if (featureOffForAll("agentConnect")) return new Response("Not found\n", { status: 404 });
  return new Response(renderInitScript(BASE_URL), {
    headers: {
      "content-type": "text/x-shellscript; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
});
