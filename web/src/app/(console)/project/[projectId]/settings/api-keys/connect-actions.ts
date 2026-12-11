"use server";

import type { ConnectAccess } from "@/lib/console/connect/access";
import { type MintConnectCodeState, mintConnectCode } from "@/lib/console/connect/console";
import { connectConsoleDeps } from "@/lib/console/connect/wiring";
import { isDbConfigured } from "@/lib/platform/db/client";

/**
 * A single-use connect code for this project: a coding agent trades it for a key that goes
 * straight into `.env` (`ratel connect`, `/init.sh`). The key sends traces; with
 * `access.sandboxes` it may also push sandboxes. Good for 15 minutes; shown once.
 */
export async function createConnectCodeAction(
  projectId: string,
  access?: ConnectAccess,
): Promise<MintConnectCodeState> {
  if (!isDbConfigured()) return { ok: false, error: "Database not connected." };
  return mintConnectCode(projectId, connectConsoleDeps(), {
    sandboxes: access?.sandboxes === true,
  });
}
