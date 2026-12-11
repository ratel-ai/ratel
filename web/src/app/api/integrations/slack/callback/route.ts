import { withRequestLog } from "@/lib/platform/request-log";
import { finishInstall, installLanding } from "@/lib/views/slack/install";
import { guarded, installDeps, respond } from "../deps";

/** Where Slack sends the person back, with a one-time code. Never logged, never repeated. */
export const GET = withRequestLog((request: Request) =>
  guarded(async () => {
    const query = new URL(request.url).searchParams;
    const result = await finishInstall(
      { state: query.get("state"), code: query.get("code"), error: query.get("error") },
      installDeps(),
    );
    if (!result.ok) return respond(result.status, result.error);
    return respond(303, null, installLanding(result));
  }),
);
