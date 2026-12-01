import { sandboxHref } from "@/lib/views/sandboxes/paths";
import {
  directMessageTarget,
  postToChannel,
  postToUser,
  type SlackWorkspaceDeps,
} from "@/lib/views/slack/channels";
import type { BuildStore, SandboxBuild } from "./build-ports";
import type { NotifyError } from "./domain/notify";
import { REASON_TEXT } from "./domain/state";

export type NotifyDeps = {
  builds: Pick<BuildStore, "toNotify" | "claimNotify" | "notifyFailed">;
  agentName(projectId: string, codeAgentId: string): Promise<string | null>;
  organizationOf(projectId: string): Promise<string | null>;
  /** The email of a Ratel user of the organization, read at send time; null when unknown. */
  emailOf(organizationId: string, userId: string): Promise<string | null>;
  /** The name of the sandbox of a ready build's version, or null. */
  sandboxName(projectId: string, versionId: string): Promise<string | null>;
  /** This deployment's public origin, for the links. */
  origin(): string;
  slack: SlackWorkspaceDeps;
  /** A warning. Never the token, never the email: only ids, reasons and Slack's codes. */
  log(fields: Record<string, unknown>, message: string): void;
  now(): Date;
};

/** The ended builds one run reads. */
const MAX_BUILDS = 50;

/**
 * Sends the Slack message of each ended build (`ready` or `failed`) that has a `notify`: one time
 * only, as `notified_at` is taken before the send. A DM goes to the Ratel user who chose it, found
 * in the workspace by their email; a message that cannot be sent sends nothing and keeps the reason
 * (`notify_error`). A Slack failure is logged and never changes the build.
 */
export async function notifyEndedBuilds(
  deps: NotifyDeps,
): Promise<{ sent: number; failed: number }> {
  const counts = { sent: 0, failed: 0 };
  for (const build of await deps.builds.toNotify(MAX_BUILDS)) {
    if (!build.notify || !(await deps.builds.claimNotify(build.id, deps.now()))) continue;
    let error: NotifyError | null;
    try {
      error = await send(build, deps);
    } catch (thrown) {
      const kind = thrown instanceof Error ? thrown.name : typeof thrown;
      deps.log({ build_id: build.id, error_type: kind }, "build notice failed");
      error = "slack_error";
    }
    if (error) {
      counts.failed += 1;
      await deps.builds.notifyFailed(build.id, error);
    } else counts.sent += 1;
  }
  return counts;
}

async function send(build: SandboxBuild, deps: NotifyDeps): Promise<NotifyError | null> {
  const notify = build.notify;
  if (!notify) return null;
  const organizationId = await deps.organizationOf(build.projectId);
  const connection = organizationId ? await deps.slack.connection(organizationId) : null;
  if (!organizationId || !connection || connection.lost) return "no_connection";
  const text = await messageOf(build, deps);
  const where = { organizationId, teamId: connection.teamId };
  let posted: { ok: true } | { ok: false; code: string };
  if (notify.kind === "channel") {
    posted = await postToChannel({ ...where, channelId: notify.channelId }, { text }, deps.slack);
  } else {
    const email = await deps.emailOf(organizationId, notify.userId);
    if (!email) return "no_email";
    const target = await directMessageTarget(organizationId, email, deps.slack);
    if (!target.ok) {
      if (target.reason !== "slack_error") return target.reason;
      deps.log({ build_id: build.id, code: target.code }, "build notice: user lookup refused");
      return "slack_error";
    }
    posted = await postToUser({ ...where, userId: target.userId }, { text }, deps.slack);
  }
  if (posted.ok) return null;
  deps.log({ build_id: build.id, kind: notify.kind, code: posted.code }, "build notice not posted");
  return "slack_error";
}

/** The agent's name, the result and a link: the sandbox when ready, else the build page. */
async function messageOf(build: SandboxBuild, deps: NotifyDeps): Promise<string> {
  const name = escapeSlack(
    (await deps.agentName(build.projectId, build.codeAgentId)) ?? "your agent",
  );
  const origin = deps.origin().replace(/\/+$/, "");
  const buildPage = `${origin}/project/${build.projectId}/sandboxes/builds/${build.id}`;
  if (build.state === "ready") {
    const sandbox = build.sandboxVersionId
      ? await deps.sandboxName(build.projectId, build.sandboxVersionId)
      : null;
    const link = sandbox ? `${origin}${sandboxHref(build.projectId, sandbox)}` : buildPage;
    return `The simulated sandbox of ${name} is ready. <${link}|Open the sandbox>`;
  }
  const why = build.reason ? ` ${REASON_TEXT[build.reason]}` : "";
  return `The simulated sandbox build of ${name} failed.${escapeSlack(why)} <${buildPage}|Open the build>`;
}

/** Slack's three control characters, so a name cannot add a link or a mention. */
function escapeSlack(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
