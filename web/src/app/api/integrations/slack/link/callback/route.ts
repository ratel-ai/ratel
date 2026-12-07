import { withRequestLog } from "@/lib/platform/request-log";
import { finishLink, LINK_NOTICES } from "@/lib/views/slack/link";
import { guarded, linkDeps, respond } from "../../deps";

export const runtime = "nodejs";

/** Where Sign in with Slack sends the person back, with a one-time code. Never logged. */
export const GET = withRequestLog((request: Request) =>
  guarded(async () => {
    const query = new URL(request.url).searchParams;
    const result = await finishLink(
      { state: query.get("state"), code: query.get("code"), error: query.get("error") },
      linkDeps(),
    );
    if (!result.ok) return respond(result.status, result.error);
    return respond(result.notice === "linked" ? 200 : 400, LINK_NOTICES[result.notice]);
  }),
);
