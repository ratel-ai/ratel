import { withRequestLog } from "@/lib/platform/request-log";
import { startLink } from "@/lib/views/slack/link";
import { guarded, linkDeps, respond } from "../../deps";

export const runtime = "nodejs";

/** The connect prompt's link, `?organizationId=`: on to Sign in with Slack. */
export const GET = withRequestLog((request: Request) =>
  guarded(async () => {
    const organizationId = new URL(request.url).searchParams.get("organizationId");
    const result = await startLink(organizationId, linkDeps());
    return result.ok ? respond(303, null, result.location) : respond(result.status, result.error);
  }),
);
