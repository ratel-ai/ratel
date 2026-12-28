"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { evalsCrumbs } from "@/lib/console/crumbs";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import type { DialogData } from "@/lib/views/evals/pages-load";
import { evalHref } from "@/lib/views/evals/paths";
import type { ServerEvalView } from "@/lib/views/mcp-evals/service";
import { SecretsEditor } from "../../sandboxes/SandboxSecrets";
import { ServerEvalDialog } from "./ServerEvalDialog";
import { ServerNetwork } from "./ServerNetwork";
import { ServerProfile } from "./ServerProfile";
import { useServerChange } from "./use-server-change";

/** While a build or a check runs, the page reads again this often. */
const REFRESH_MS = 4_000;

/**
 * The evals of one MCP server of the code: its evals, then all that a run of it uses: the image and
 * the tools, the hosts it may call, its secrets and how its container starts.
 */
export function ServerView({
  projectId,
  server,
  dialog,
  canEdit,
  isAdmin,
  now,
}: {
  projectId: string;
  server: ServerEvalView;
  dialog: DialogData;
  canEdit: boolean;
  isAdmin: boolean;
  now: string;
}) {
  const [creating, setCreating] = useState(false);
  const router = useRouter();
  const busy = server.image.building || server.check.state === "running";
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [busy, router]);
  const editable = canEdit && server.problem === null;
  return (
    <Page>
      <PageHeader
        title={server.name}
        description={`MCP server · ${server.repository ?? "no linked repository"} · ${server.entryPoint}`}
        crumbs={evalsCrumbs(projectId)}
        actions={
          editable ? (
            <Button
              variant="primary"
              disabled={server.tools.length === 0}
              title={server.tools.length === 0 ? "Read the tools of the server first." : undefined}
              onClick={() => setCreating(true)}
            >
              New eval
            </Button>
          ) : null
        }
      />
      <PageBody>
        {server.problem ? (
          <Callout tone="warning" title={server.problem.message}>
            {server.problem.next}
          </Callout>
        ) : null}
        <ServerEvals projectId={projectId} server={server} />
        <ServerImage projectId={projectId} server={server} canEdit={editable} now={now} />
        <ServerNetwork projectId={projectId} server={server} canEdit={canEdit} now={now} />
        <SecretsEditor
          title="Secrets"
          description="Only these secrets reach the server in an eval. A secret of the project is never used, so production values stay out. Set test values here."
          endpoint={(name) =>
            `/api/projects/${projectId}/evals/servers/${server.serverId}/secrets/${encodeURIComponent(name)}`
          }
          rows={server.secrets.map(({ name, set }) => ({
            name,
            hasValue: set,
            badge: set ? null : <Badge tone="warning">No value</Badge>,
            detail: null,
          }))}
          canEdit={canEdit && isAdmin}
          removeText="The profile has no such secret after this, and the next run starts without it."
        />
        <ServerProfile
          key={JSON.stringify(server.profile)}
          projectId={projectId}
          server={server}
          canEdit={canEdit}
        />
      </PageBody>
      {editable ? (
        <ServerEvalDialog
          key={creating ? "open" : "closed"}
          projectId={projectId}
          server={server}
          library={dialog.library}
          open={creating}
          onOpenChange={setCreating}
        />
      ) : null}
    </Page>
  );
}

const KIND_LABELS = { mcp_task: "Agent task", mcp_call: "Direct calls" } as const;

function ServerEvals({ projectId, server }: { projectId: string; server: ServerEvalView }) {
  return (
    <Section
      title="Evals"
      description="An agent task gives a request to a reference agent that has the tools of the server. A direct call runs one tool with fixed arguments."
    >
      {server.evals.length === 0 ? (
        <p className="text-ui text-fg-subtle">No eval yet.</p>
      ) : (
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
      )}
    </Section>
  );
}

function tasksFirst(a: { kind: string }, b: { kind: string }): number {
  return Number(b.kind === "mcp_task") - Number(a.kind === "mcp_task");
}

function ServerImage({
  projectId,
  server,
  canEdit,
  now,
}: {
  projectId: string;
  server: ServerEvalView;
  canEdit: boolean;
  now: string;
}) {
  const { change, pending, error } = useServerChange(projectId, server.serverId);
  const { image, check, tools } = server;
  return (
    <Section
      title="Image and tools"
      description="Ratel builds the image from the Dockerfile and runs the server from it. It never calls the production address."
      actions={
        canEdit ? (
          <>
            <Button
              size="sm"
              loading={pending || image.building}
              onClick={() => change("POST", "build", undefined, "The build started.")}
            >
              {image.newest ? "Build again" : "Build image"}
            </Button>
            <Button
              size="sm"
              disabled={!image.readyVersionId}
              loading={check.state === "running"}
              onClick={() => change("POST", "check", undefined, "The server starts.")}
            >
              Read tools
            </Button>
          </>
        ) : null
      }
    >
      {(error ?? image.error) ? (
        <Callout tone="danger" title="Not started">
          {error ?? image.error}
        </Callout>
      ) : null}
      {check.state === "failed" ? (
        <Callout tone="danger" title="The server did not answer">
          {check.message}
        </Callout>
      ) : null}
      <p className="text-ui text-fg-muted" aria-live="polite">
        {imageLine(server, now)}
      </p>
      {tools.length > 0 ? (
        <ul className="divide-y divide-line rounded-lg border border-line bg-raised">
          {tools.map((tool) => (
            <li key={tool.name} className="flex flex-col gap-0.5 px-4 py-2.5">
              <span className="flex items-center gap-2">
                <code translate="no" className="min-w-0 truncate font-mono text-ui text-fg">
                  {tool.name}
                </code>
                {tool.readOnly ? (
                  <Badge tone="neutral">Read only</Badge>
                ) : (
                  <Badge tone={server.profile.disposableData ? "neutral" : "warning"}>
                    {server.profile.disposableData ? "Can write" : "Can write, does not run"}
                  </Badge>
                )}
              </span>
              {tool.description ? (
                <span className="line-clamp-2 text-xs text-fg-subtle">{tool.description}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

function imageLine({ image, check, tools }: ServerEvalView, now: string): string {
  if (image.waiting) return "The build waits for the source of the repository.";
  if (!image.newest) return "No image yet.";
  const { status, reason, commit, createdAt } = image.newest;
  const at = `${commit ? `commit ${commit.slice(0, 7)}, ` : ""}${formatRelativeTime(createdAt, now)}`;
  if (image.building) return `The image builds (${at}).`;
  if (status !== "ready") return `The last build failed (${at}): ${reason ?? "no reason"}.`;
  const read = check.at
    ? ` ${tools.length} ${tools.length === 1 ? "tool" : "tools"} read ${formatRelativeTime(check.at, now)}.`
    : " Read the tools to start.";
  return `The image is ready (${at}).${read}`;
}
