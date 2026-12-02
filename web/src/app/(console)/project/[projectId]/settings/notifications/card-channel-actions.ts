"use server";

import { revalidatePath } from "next/cache";
import { agentsEnabled } from "@/lib/agents/gate";
import {
  type CardChannelResult,
  readCardChannel,
  setCardChannel,
} from "@/lib/agents/slack/actions";
import { cardChannelDeps } from "@/lib/agents/slack/channel-wiring";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";

const logger = getLogger("agents/slack-channel");

function deps(projectId: string) {
  return cardChannelDeps(
    {
      getSession: getSessionContext,
      findProjectScope: (id) => findProjectScope(id),
      enabled: (subject) => agentsEnabled(subject),
      isRestricted: isRestrictedBySupportSession,
    },
    async () => (await findProjectScope(projectId))?.role === "admin",
  );
}

/** The channel of the project's cards. */
export async function readCardChannelAction(projectId: string): Promise<CardChannelResult> {
  return guarded(() => readCardChannel({ projectId }, deps(projectId)));
}

/** Set or clear (null) the channel of the project's cards: organization admins. */
export async function setCardChannelAction(
  projectId: string,
  channelId: string | null,
): Promise<CardChannelResult> {
  return guarded(async () => {
    const result = await setCardChannel({ projectId, channelId }, deps(projectId));
    if (result.ok) revalidatePath(`/project/${projectId}/settings/notifications`);
    return result;
  });
}

async function guarded(work: () => Promise<CardChannelResult>): Promise<CardChannelResult> {
  if (!isDbConfigured()) return { ok: false, error: "No database is connected." };
  try {
    return await work();
  } catch (error) {
    logger.error({ error: error instanceof Error ? error.name : "unknown" }, "card channel failed");
    return { ok: false, error: "The channel could not be changed. Try again." };
  }
}
