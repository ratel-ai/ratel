import { after } from "next/server";
import { handleSlackEvent } from "@/lib/agents/slack/dm";
import { slackDmDeps } from "@/lib/agents/slack/dm-wiring";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { withRequestLog } from "@/lib/platform/request-log";

export const runtime = "nodejs";

const logger = getLogger("agents/slack");
/** Slack's own limit of an event's body. */
const MAX_BODY_BYTES = 1_000_000;

/**
 * Where Slack's Events API sends a DM to the bot (`message.im`): the User Agent answers it. The
 * raw body is read once, as Slack signed it. The agent works after the answer: Slack waits 3
 * seconds.
 */
export const POST = withRequestLog(async (request: Request) => {
  if (!isDbConfigured()) return new Response(null, { status: 503 });
  try {
    const body = await request.text();
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) return new Response(null, { status: 413 });
    const answer = await handleSlackEvent(
      body,
      request.headers,
      slackDmDeps((work) => after(work)),
    );
    return answer.body
      ? Response.json(answer.body, { status: answer.status })
      : new Response(null, { status: answer.status });
  } catch (error) {
    // The type only: the body holds the person's words.
    logger.error({ error: error instanceof Error ? error.name : "unknown" }, "slack event failed");
    return new Response(null, { status: 500 });
  }
});
