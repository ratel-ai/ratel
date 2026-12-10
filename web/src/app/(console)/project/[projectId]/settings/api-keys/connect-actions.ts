"use server";

import { type MintConnectCodeState, mintConnectCode } from "@/lib/console/connect/console";
import { connectConsoleDeps } from "@/lib/console/connect/wiring";
import { isDbConfigured } from "@/lib/platform/db/client";

/**
 * A single-use connect code for this project: a coding agent trades it for an ingest key that
 * goes straight into `.env` (`ratel connect`, `/init.sh`). Good for 15 minutes; shown once.
 */
export async function createConnectCodeAction(projectId: string): Promise<MintConnectCodeState> {
  if (!isDbConfigured()) return { ok: false, error: "Database not connected." };
  return mintConnectCode(projectId, connectConsoleDeps());
}
