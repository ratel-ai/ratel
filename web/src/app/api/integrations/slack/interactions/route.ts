import { after } from "next/server";
import { handleSlackInteraction } from "@/lib/agents/slack/interactions";
import { slackInteractionDeps } from "@/lib/agents/slack/wiring";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { withRequestLog } from "@/lib/platform/request-log";

export const runtime = "nodejs";

const logger = getLogger("agents/slack");
/** Slack's own limit of an interaction's body. */
const MAX_BODY_BYTES = 1_000_000;

/**
 * Where Slack sends a press of a card's button and a submitted feedback form. The raw body is
 * read once, as Slack signed it. The card action runs after the answer: Slack waits 3 seconds.
 */
export const POST = withRequestLog(async (request: Request) => {
  if (!isDbConfigured()) return new Response(null, { status: 503 });
  try {
    const body = await request.text();
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) return new Response(null, { status: 413 });
    const answer = await handleSlackInteraction(
      body,
      request.headers,
      slackInteractionDeps((work) => after(work)),
    );
    return answer.body
      ? Response.json(answer.body, { status: answer.status })
      : new Response(null, { status: answer.status });
  } catch (error) {
    // The type only: the body holds the person's words.
    logger.error(
      { error: error instanceof Error ? error.name : "unknown" },
      "slack interaction failed",
    );
    return new Response(null, { status: 500 });
  }
});
