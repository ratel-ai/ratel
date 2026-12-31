"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Disclosure } from "@ratel/design-system/disclosure";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import { type Step, Steps } from "@ratel/design-system/steps";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import type { DialogData } from "@/lib/views/evals/pages-load";
import { evalHref } from "@/lib/views/evals/paths";
import {
  buildAdvice,
  buildOutput,
  buildProgress,
  passedLimit,
  SETUP_STEPS,
  type SetupStep,
} from "@/lib/views/mcp-evals/domain/setup";
import type { ServerEvalView } from "@/lib/views/mcp-evals/service";
import { useRefreshWhile } from "../use-refresh-while";
import { ServerEvalDialog } from "./ServerEvalDialog";
import { ServerSettings } from "./ServerSettings";
import { useHostStates } from "./use-host-states";
import { type ServerChange, useServerChange } from "./use-server-change";

/**
 * One MCP server of the code. Until it has an eval, the page is one sequence: settings, build,
 * tools, first eval, with one main action at a time (`domain/setup.ts`). After that it shows the
 * evals first, then the image and the tools, and the settings are folded. The body only: the page
 * draws the header, with `ServerActions` after the first eval.
 */
export function ServerView({
  projectId,
  server: loaded,
  library,
  canEdit,
  isAdmin,
  now,
}: {
  projectId: string;
  server: ServerEvalView;
  library: DialogData["library"];
  canEdit: boolean;
  isAdmin: boolean;
  now: string;
}) {
  const server = { ...loaded, hosts: useHostStates(projectId, loaded) };
  const stopped = server.hosts.flatMap(({ message }) => message ?? []);
  const { setup } = server;
  // A failure opens the settings one time, and keeps what a person already typed in them.
  const failed = setup.state === "failed";
  const [wasFailed, setWasFailed] = useState(failed);
  const [settingsOpen, setSettingsOpen] = useState(failed);
  if (failed !== wasFailed) {
    setWasFailed(failed);
    if (failed) setSettingsOpen(true);
  }
  useRefreshWhile(setup.state === "running");
  const change = useServerChange(projectId, server.serverId);
  const editable = canEdit && server.problem === null;
  const hasEvals = server.evals.length > 0;
  const settings = (thenBuild: boolean) => (
    <ServerSettings
      projectId={projectId}
      server={server}
      canEdit={canEdit}
      isAdmin={isAdmin}
      now={now}
      change={change}
      thenBuild={thenBuild}
    />
  );
  return (
    <>
      {server.problem ? (
        <Callout tone="warning" title={server.problem.message}>
          {server.problem.next}
        </Callout>
      ) : null}
      {stopped.length > 0 ? (
        <Callout tone="warning" title="No run starts with the present hosts">
          {stopped.join(" ")} The hosts are in the settings, under Network.
        </Callout>
      ) : null}
      {hasEvals ? <ServerEvals projectId={projectId} server={server} /> : null}
      {setup.step === null || setup.step === "done" ? null : (
        <Section
          title={hasEvals ? "Before the next run" : "Set up the first eval"}
          description="Ratel builds the server from your code and runs it in a closed container. It never calls the production address."
        >
          <ServerSetup
            server={server}
            step={setup.step}
            canEdit={editable}
            change={change}
            now={now}
            newEval={<ServerActions projectId={projectId} server={server} library={library} />}
            settings={settings}
          />
        </Section>
      )}
      {server.tools.length > 0 ? (
        <ServerTools server={server} change={change} canEdit={editable} now={now} />
      ) : null}
      {setup.step === "settings" ? null : (
        <Disclosure
          title="Settings"
          hint={settingsLine(server)}
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
        >
          {settings(false)}
        </Disclosure>
      )}
    </>
  );
}

/** "New eval" with its dialog: in the header of the page, or in the last step of the setup. */
export function ServerActions({
  projectId,
  server,
  library,
}: {
  projectId: string;
  server: ServerEvalView;
  library: DialogData["library"];
}) {
  const [creating, setCreating] = useState(false);
  return (
    <>
      <Button
        variant="primary"
        className="self-start"
        disabled={server.tools.length === 0}
        onClick={() => setCreating(true)}
      >
        New eval
      </Button>
      <ServerEvalDialog
        key={creating ? "open" : "closed"}
        projectId={projectId}
        server={server}
        library={library}
        open={creating}
        onOpenChange={setCreating}
      />
    </>
  );
}

const STEP_WORDS: Record<SetupStep, { title: string; line: string }> = {
  settings: {
    title: "Check the settings",
    line: "Ratel read them from the code. Correct the ones that are a guess.",
  },
  build: {
    title: "Build the image",
    line: "Ratel builds the Dockerfile. This takes some minutes.",
  },
  tools: {
    title: "Start the server and read its tools",
    line: "Ratel starts the image one time. It calls no tool.",
  },
  eval: {
    title: "Make the first eval",
    line: "Give a task to an agent that has these tools, or call one tool.",
  },
};

/** The sequence of the setup. Only the present step has an action. */
function ServerSetup({
  server,
  step: present,
  canEdit,
  change,
  now,
  newEval,
  settings,
}: {
  server: ServerEvalView;
  step: SetupStep;
  canEdit: boolean;
  change: ServerChange;
  now: string;
  newEval: ReactNode;
  settings: (thenBuild: boolean) => ReactNode;
}) {
  const { setup, image, check } = server;
  const failed = setup.state === "failed";
  const running = setup.state === "running";
  const at = SETUP_STEPS.indexOf(present);
  const buildLog = buildOutput(image);
  const tooLong = passedLimit(buildLog ?? "");
  const action = (path: "build" | "check", label: string, title: string) =>
    canEdit ? (
      <Button
        variant="primary"
        className="self-start"
        loading={change.pending || running}
        onClick={() => change.change("POST", path, undefined, title)}
      >
        {label}
      </Button>
    ) : null;
  /** What the present step shows. */
  const body: Record<SetupStep, ReactNode> = {
    // With an image, a secret or a host stops the server, so a save needs no new build.
    settings: (
      <>
        <Blockers server={server} />
        {settings(!image.readyVersionId || image.outdated)}
      </>
    ),
    build: (
      <>
        {failed ? (
          <Problem
            title={
              tooLong
                ? `The build passed its limit of ${image.limitMinutes} minutes`
                : "The image was not built"
            }
            next={buildAdvice(buildLog ?? "")}
            log={buildLog}
          />
        ) : null}
        {running ? (
          <p className="text-xs text-fg-muted tabular-nums">{buildProgress(image, now)}</p>
        ) : null}
        {action("build", failed ? "Build again" : "Build the image", "The build starts.")}
      </>
    ),
    tools: (
      <>
        {failed ? (
          <Problem
            title={check.message ?? "The server did not start."}
            next={check.next}
            log={check.log}
          />
        ) : null}
        {action("check", failed ? "Try again" : "Read the tools", "The server starts.")}
      </>
    ),
    eval: canEdit ? newEval : null,
  };
  const steps = SETUP_STEPS.map((id, index): Step => {
    const { title, line } = STEP_WORDS[id];
    if (index > at) return { id, title, state: "todo" };
    if (index < at) return { id, title, state: "done", description: doneLine(id, server, now) };
    const state = failed ? "problem" : running ? "running" : "current";
    return {
      id,
      title,
      state,
      description: line,
      selected: true,
      children: (
        <div className="flex flex-col gap-3">
          {body[id]}
          {canEdit ? null : (
            <p className="text-xs text-fg-subtle">
              Your role can only read. Ask a member of the project who can edit to continue.
            </p>
          )}
          {change.error && id !== "settings" ? (
            <p role="alert" className="text-xs text-danger">
              {change.error}
            </p>
          ) : null}
        </div>
      ),
    };
  });
  return <Steps label="Set up the evals of the server" steps={steps} />;
}

/** What stops a start although the image is ready. */
function Blockers({ server }: { server: ServerEvalView }) {
  if (!server.image.readyVersionId) return null;
  const unset = server.secrets.filter(({ set }) => !set).map(({ name }) => name);
  const refused = server.hosts.filter(({ state }) => state === "refused").map(({ host }) => host);
  if (unset.length + refused.length === 0) return null;
  return (
    <Callout tone="warning" title="The server cannot start yet">
      {unset.length > 0
        ? `An admin sets a test value for ${unset.join(", ")} under Secrets, or removes it. `
        : null}
      {refused.length > 0
        ? `Production uses ${refused.join(", ")}. Take it off the network list, or permit it there.`
        : null}
    </Callout>
  );
}

function Problem({ title, next, log }: { title: string; next: string | null; log: string | null }) {
  return (
    <>
      <Callout tone="danger" title={title}>
        {next}
      </Callout>
      {log ? (
        // The end explains the failure: a reversed column opens at its end.
        <div className="flex max-h-64 flex-col-reverse overflow-auto rounded-md border border-line bg-raised p-3">
          <pre
            translate="no"
            className="font-mono text-xs break-words whitespace-pre-wrap text-fg-muted"
          >
            {log}
          </pre>
        </div>
      ) : null}
    </>
  );
}

function doneLine(step: SetupStep, server: ServerEvalView, now: string): string {
  if (step === "settings") return settingsLine(server);
  if (step === "build") return imageLine(server, now);
  return `${counted(server.tools.length)} read.`;
}

function settingsLine({ profile }: ServerEvalView): string {
  const { dockerfile, buildTarget, transport, port, path } = profile;
  return [
    dockerfile ?? "No Dockerfile",
    buildTarget === null ? null : `stage ${buildTarget}`,
    transport === "http" ? `port ${port}` : "stdio",
    transport === "http" ? `path ${path}` : null,
  ]
    .filter((part) => part !== null)
    .join(", ");
}

const KIND_LABELS = { mcp_task: "Agent task", mcp_call: "Direct calls" } as const;

function ServerEvals({ projectId, server }: { projectId: string; server: ServerEvalView }) {
  return (
    <Section
      title="Evals"
      description="An agent task gives a request to a reference agent that has the tools of the server. A direct call runs one tool with fixed arguments."
    >
      <ul className="divide-y divide-line rounded-lg border border-line bg-raised">
        {[...server.evals].sort(tasksFirst).map(({ id, name, kind }) => (
          <li key={id} className="flex items-center gap-3 px-4 py-2.5">
            <Link
              href={evalHref(projectId, id)}
              className="min-w-0 truncate text-ui font-medium text-fg hover:underline"
            >
              {name}
            </Link>
            <Badge tone="neutral">{KIND_LABELS[kind]}</Badge>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function tasksFirst(a: { kind: string }, b: { kind: string }): number {
  return Number(b.kind === "mcp_task") - Number(a.kind === "mcp_task");
}

/** The tools that Ratel read. With an eval, the buttons that build and read again are here. */
function ServerTools({
  server,
  change: { change, pending },
  canEdit,
  now,
}: {
  server: ServerEvalView;
  change: ServerChange;
  canEdit: boolean;
  now: string;
}) {
  const { tools, profile, setup } = server;
  return (
    <Section
      title={`Tools ${tools.length}`}
      description={imageLine(server, now)}
      actions={
        canEdit && setup.step === "done" ? (
          <>
            <Button
              size="sm"
              loading={pending}
              onClick={() => change("POST", "build", undefined, "The build starts.")}
            >
              Build again
            </Button>
            <Button
              size="sm"
              loading={pending}
              onClick={() => change("POST", "check", undefined, "The server starts.")}
            >
              Read the tools again
            </Button>
          </>
        ) : null
      }
    >
      <ul className="max-h-[32rem] divide-y divide-line overflow-y-auto rounded-lg border border-line bg-raised">
        {tools.map((tool) => (
          <li key={tool.name} className="flex flex-col gap-0.5 px-4 py-2.5">
            <span className="flex items-center gap-2">
              <code translate="no" className="min-w-0 truncate font-mono text-ui text-fg">
                {tool.name}
              </code>
              {tool.readOnly ? (
                <Badge tone="neutral">Read only</Badge>
              ) : (
                <Badge tone={profile.disposableData ? "neutral" : "warning"}>
                  {profile.disposableData ? "Can write" : "Can write, does not run"}
                </Badge>
              )}
            </span>
            {tool.description ? (
              <span className="line-clamp-2 text-xs text-fg-subtle">{tool.description}</span>
            ) : null}
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** The image that runs take, and when its tools were read. */
function imageLine({ image, check, tools }: ServerEvalView, now: string): string {
  if (!image.ready) return "No image yet.";
  const { commit, createdAt } = image.ready;
  const built = `Image of ${commit ? `commit ${commit.slice(0, 7)}` : "your code"}, ${formatRelativeTime(createdAt, now)}.`;
  return check.at && tools.length > 0
    ? `${built} ${counted(tools.length)} read ${formatRelativeTime(check.at, now)}.`
    : built;
}

function counted(tools: number): string {
  return `${tools} ${tools === 1 ? "tool" : "tools"}`;
}
