import { withRequestLog } from "@/lib/platform/request-log";
import { startInstall } from "@/lib/views/slack/install";
import { guarded, installDeps, respond } from "../deps";

/**
 * Add to Slack: `?projectId=`, the project whose Notifications page the person comes back to, or
 * its Overview, where the setup is, with `&returnTo=onboarding`.
 */
export const GET = withRequestLog((request: Request) =>
  guarded(async () => {
    const query = new URL(request.url).searchParams;
    const result = await startInstall(query.get("projectId"), installDeps(), {
      returnTo: query.get("returnTo"),
    });
    return result.ok ? respond(303, null, result.location) : respond(result.status, result.error);
  }),
);
