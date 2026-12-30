"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { Checkbox } from "@ratel/design-system/checkbox";
import { cn } from "@ratel/design-system/cn";
import { Select } from "@ratel/design-system/select";
import { toast } from "@ratel/design-system/toast";
import { Bell, Check, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import {
  buildAgainAction,
  setBuildNotifyAction,
  startSourceBuildAction,
} from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import { buildPageHref } from "@/lib/console/sandboxes/create-wizard";
import { newSandboxEvalHref } from "@/lib/views/evals/paths";
import type {
  BuildStagesView,
  SandboxBuildPage,
  SlackNotifyOptions,
} from "@/lib/views/repositories";

/** Why a private DM is not offered, in one true line. */
const DM_UNAVAILABLE: Record<Exclude<SlackNotifyOptions["dm"], "available">, string> = {
  not_in_workspace: "A private DM needs your email in the Slack workspace.",
  no_email: "A private DM needs your email, and Ratel has no email for your account.",
  reconnect_needed: "A private DM needs Slack connected again.",
};

/** How often the page asks for the build's state while it runs. */
const POLL_MS = 10_000;

const NOTIFY_ERROR: Record<string, string> = {
  no_connection: "No Slack message was sent: Slack is not connected.",
  no_scope: "No Slack message was sent: connect Slack again to allow private messages.",
  not_found: "No Slack message was sent: your email is not in the Slack workspace.",
  no_email: "No Slack message was sent: Ratel knows no email for you.",
  slack_error: "No Slack message was sent: Slack refused it.",
};

/**
 * The build page of a simulated agent: the three stages, one line of status, the log on demand,
 * and the card that chooses a Slack message at the end (only with Slack connected). The page asks
 * again every 10 seconds while the build runs.
 */
export function BuildProgress({
  projectId,
  build,
  stages,
  slack,
  slackSettingsHref,
  sandboxHref,
  canWrite,
}: {
  projectId: string;
  build: SandboxBuildPage;
  stages: BuildStagesView;
  slack: SlackNotifyOptions;
  /** The organization's Slack settings, for an admin; null for anyone else. */
  slackSettingsHref: string | null;
  /** The ready sandbox, when there is one. */
  sandboxHref: string | null;
  canWrite: boolean;
}) {
  const router = useRouter();
  const ended = build.state === "ready" || build.state === "failed";
  const [showLog, setShowLog] = useState(false);
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    if (ended) return;
    const timer = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [ended, router]);

  function buildAgain() {
    // Loading until the next page is on screen.
    startTransition(async () => {
      // An action that throws (the network, an outage) must not reach the error boundary: a
      // transition shows its error there.
      const result = await (build.kind === "source"
        ? startSourceBuildAction(projectId, build.codeAgentId)
        : buildAgainAction(projectId, build.codeAgentId)
      ).catch(() => ({ ok: false as const, error: "Try again in a moment." }));
      if (!result.ok || !result.buildId) {
        toast({
          title: "Couldn't start the build",
          description: result.ok ? undefined : result.error,
          tone: "danger",
        });
        return;
      }
      const { buildId } = result;
      startTransition(() => router.push(buildPageHref(projectId, buildId)));
    });
  }

  return (
    <div className="mx-auto flex w-full max-w-[42rem] flex-col gap-6 px-6 py-10">
      <header className="flex flex-col gap-1 border-b border-line pb-5">
        <h2 className="text-xl font-semibold tracking-tight text-fg">Sandbox for {build.name}</h2>
        {build.repository ? (
          <p translate="no" className="text-sm text-fg-muted">
            {build.repository}
          </p>
        ) : null}
      </header>
      <StageTrack stages={stages} />
      <p role="status" className="text-sm text-fg">
        {statusLine(build, stages)}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {build.state === "ready" && sandboxHref ? (
          <Link href={sandboxHref} className={buttonVariants({ variant: "primary" })}>
            Open the sandbox
          </Link>
        ) : null}
        {build.state === "ready" && build.sandboxName ? (
          <Link
            href={newSandboxEvalHref(projectId, build.sandboxName)}
            className={buttonVariants({ variant: "secondary" })}
          >
            New eval
          </Link>
        ) : null}
        {build.state === "failed" ? (
          <Button variant="primary" disabled={!canWrite} loading={busy} onClick={buildAgain}>
            Build again
          </Button>
        ) : null}
        {build.log ? (
          <Button aria-expanded={showLog} onClick={() => setShowLog(!showLog)}>
            {showLog ? "Hide log" : "Show log"}
          </Button>
        ) : null}
      </div>
      {showLog && build.log ? (
        <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-app p-3 font-mono text-xs text-fg-muted">
          {build.log}
        </pre>
      ) : null}
      {slack.connected && !ended ? (
        <NotifyCard
          projectId={projectId}
          build={build}
          slack={slack}
          slackSettingsHref={slackSettingsHref}
          canWrite={canWrite && !ended}
        />
      ) : null}
      {build.notifyError ? (
        <p className="text-ui text-fg-muted">
          {NOTIFY_ERROR[build.notifyError] ?? NOTIFY_ERROR.slack_error}
        </p>
      ) : null}
    </div>
  );
}

function StageTrack({ stages }: { stages: BuildStagesView }) {
  return (
    <ol aria-label="Build stages" className="grid grid-cols-3">
      {stages.stages.map((stage, index) => (
        <li
          key={stage.key}
          aria-current={stage.state === "active" ? "step" : undefined}
          className="flex flex-col gap-2"
        >
          <div className="flex items-center">
            <span
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-full border [&_svg]:size-3.5",
                stage.state === "done" && "border-success text-success",
                stage.state === "active" && "border-accent-mark",
                stage.state === "failed" && "border-danger text-danger",
                stage.state === "todo" && "border-line-strong",
              )}
            >
              {stage.state === "done" ? <Check aria-hidden /> : null}
              {stage.state === "failed" ? <X aria-hidden /> : null}
              {stage.state === "active" ? (
                <span className="size-2.5 animate-pulse rounded-full bg-accent-mark motion-reduce:animate-none" />
              ) : null}
            </span>
            {index < 2 ? <span aria-hidden className="mx-2 h-px flex-1 bg-line" /> : null}
          </div>
          <span
            className={cn(
              "text-ui",
              stage.state === "todo" ? "text-fg-subtle" : "font-medium text-fg",
            )}
          >
            {stage.label}
            <span className="sr-only">: {stage.state}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

function statusLine(build: SandboxBuildPage, stages: BuildStagesView): string {
  if (stages.waiting) return stages.waiting.text;
  if (stages.failure) return stages.failure.text;
  if (build.state === "ready") return "The sandbox is ready.";
  if (build.state === "building") {
    return build.kind === "source"
      ? `Ratel builds the image of ${build.commitSha.slice(0, 7)}, then checks it.`
      : "Ratel builds the sandbox from the code and the traces.";
  }
  return "Ratel sets up the build.";
}

/**
 * `Notify me when it is ready`: a private Slack DM when one is possible, else a channel, with one
 * line that says why a DM is not possible. Each change is stored on the build.
 */
function NotifyCard({
  projectId,
  build,
  slack,
  slackSettingsHref,
  canWrite,
}: {
  projectId: string;
  build: SandboxBuildPage;
  slack: SlackNotifyOptions;
  slackSettingsHref: string | null;
  canWrite: boolean;
}) {
  const [notify, setNotify] = useState(build.notify);
  const [saving, setSaving] = useState(false);

  async function save(next: typeof notify) {
    setSaving(true);
    const before = notify;
    setNotify(next);
    try {
      const result = await setBuildNotifyAction(
        projectId,
        build.id,
        next === null ? null : next.kind === "dm" ? { kind: "dm" } : next,
      );
      if (!result.ok) {
        setNotify(before);
        toast({ title: "Couldn't save the choice", description: result.error, tone: "danger" });
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-labelledby="notify-title"
      className="flex flex-col gap-3 rounded-lg border border-line bg-raised p-4"
    >
      <h3 id="notify-title" className="flex items-center gap-2 text-sm font-semibold text-fg">
        <Bell aria-hidden className="size-4 text-fg-subtle" />
        Notify me when it is ready
      </h3>
      {notify?.kind === "dm" && !notify.mine ? (
        <p className="text-ui text-fg-muted">A teammate gets a private Slack DM for this build.</p>
      ) : slack.dm === "available" ? (
        <Checkbox
          label="Private Slack DM"
          checked={notify?.kind === "dm"}
          disabled={!canWrite || saving}
          onCheckedChange={(checked) => save(checked ? { kind: "dm", mine: true } : null)}
        />
      ) : (
        <>
          <Select
            aria-label="Slack channel"
            placeholder="No message"
            disabled={!canWrite || saving}
            value={notify?.kind === "channel" ? notify.channelId : ""}
            onValueChange={(value) => save(value ? { kind: "channel", channelId: value } : null)}
            options={[
              { value: "", label: "No message" },
              ...slack.channels.map((channel) => ({
                value: channel.id,
                label: `#${channel.name}`,
              })),
            ]}
          />
          <p className="text-ui text-fg-muted">
            {DM_UNAVAILABLE[slack.dm]}{" "}
            {slack.dm === "reconnect_needed" && slackSettingsHref ? (
              <Link href={slackSettingsHref} className="underline underline-offset-4 hover:text-fg">
                Open the Slack settings
              </Link>
            ) : null}
          </p>
        </>
      )}
      <p className="text-ui text-fg-subtle">You can leave this page while the build runs.</p>
    </section>
  );
}
