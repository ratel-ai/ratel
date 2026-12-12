"use server";

import { type DecideDeviceState, decideConnectDevice } from "@/lib/console/connect/console";
import { connectConsoleDeps } from "@/lib/console/connect/wiring";
import { isDbConfigured } from "@/lib/platform/db/client";

/**
 * /connect: a person approves a device for one of their projects, or denies it. The device then
 * gets the project's ingest key on its next poll (`POST /api/v1/connect/device/token`).
 */
export async function approveDeviceAction(input: {
  userCode: string;
  projectId: string;
}): Promise<DecideDeviceState> {
  if (!isDbConfigured()) return { ok: false, error: "Database not connected." };
  return decideConnectDevice(
    { userCode: input?.userCode, decision: "approve", projectId: input?.projectId },
    connectConsoleDeps(),
  );
}

export async function denyDeviceAction(input: { userCode: string }): Promise<DecideDeviceState> {
  if (!isDbConfigured()) return { ok: false, error: "Database not connected." };
  return decideConnectDevice({ userCode: input?.userCode, decision: "deny" }, connectConsoleDeps());
}
