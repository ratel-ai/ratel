"use client";

import { Badge, type Tone } from "@ratel/design-system/badge";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { EmptyState } from "@ratel/design-system/states";
import { Box, GitFork, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SandboxEntryWords } from "@/lib/console/sandboxes/entry-words";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import type { SandboxListModel, SandboxListRow } from "@/lib/views/sandboxes/page-model";
import { NewSandboxDialog } from "./NewSandboxDialog";
import { ProjectSecrets } from "./SandboxSecrets";
import { ProblemsCallout, VERSION_STATUS } from "./sandbox-status";

/**
 * How the list starts an agent from GitHub (`githubRepositories` on): the wizard, or the GitHub
 * connection first. Null without the flag or without a GitHub App.
 */
export type SandboxCreateEntry =
  | { kind: "wizard"; href: string }
  | { kind: "connect"; url: string }
  | null;

/** A code agent whose simulated sandbox is still in creation: it opens its build page. */
export type PendingRow = {
  buildId: string;
  name: string;
  repository: string | null;
  state: "waiting_for_traces" | "queued" | "building" | "failed";
  startedAt: string;
  href: string;
};

type Row = ({ kind: "sandbox" } & SandboxListRow) | ({ kind: "pending" } & PendingRow);

const PENDING_STATE: Record<PendingRow["state"], { label: string; tone: Tone }> = {
  queued: { label: "Creating", tone: "info" },
  building: { label: "Creating", tone: "info" },
  waiting_for_traces: { label: "Waiting for traces", tone: "neutral" },
  failed: { label: "Failed", tone: "danger" },
};

/** The Sandboxes page: one row a sandbox, the "New sandbox" dialog, and the project secrets. */
export function SandboxesList({
  model,
  projectName,
  ratelUrl,
  now,
  create = null,
  pending = [],
  words,
}: {
  model: SandboxListModel;
  projectName: string;
  /** The public address of this server. */
  ratelUrl: string;
  /** ISO time the page was rendered, so relative times agree on server and client. */
  now: string;
  create?: SandboxCreateEntry;
  /** The simulated agents in creation (`githubRepositories` on, with a builder), first in the list. */
  pending?: readonly PendingRow[];
  /** The words of the way into the wizard, which depend on the edition's builder. */
  words: SandboxEntryWords;
}) {
  const router = useRouter();
  const columns: Column<Row>[] = [
    {
      id: "name",
      header: "Name",
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <Link href={row.href} className="font-medium text-fg hover:underline">
            {row.name}
          </Link>
          {row.kind === "pending" && row.repository ? (
            <span translate="no" className="truncate text-xs text-fg-subtle">
              {row.repository}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      id: "newest",
      header: "Newest version",
      width: "18rem",
      cell: (row) =>
        row.kind === "pending" ? (
          <Badge tone={PENDING_STATE[row.state].tone} className="w-fit whitespace-nowrap">
            {PENDING_STATE[row.state].label}
          </Badge>
        ) : (
          <span className="inline-flex items-center gap-2">
            <Badge tone={VERSION_STATUS[row.newest.status].tone}>
              {VERSION_STATUS[row.newest.status].label}
            </Badge>
            <code className="font-mono text-xs text-fg-muted">
              {row.newest.commit?.slice(0, 12) ?? row.newest.id.slice(0, 8)}
            </code>
            <span className="text-xs text-fg-subtle">
              {row.versions === 1 ? "1 version" : `${row.versions} versions`}
            </span>
          </span>
        ),
    },
    {
      id: "push",
      header: "Last push",
      width: "9rem",
      hiddenBelow: "sm",
      cell: (row) => {
        const at = row.kind === "pending" ? row.startedAt : row.lastPushAt;
        return (
          <span className="text-fg-muted" title={at}>
            {formatRelativeTime(at, now)}
          </span>
        );
      },
    },
    {
      id: "run",
      header: "Last run",
      width: "9rem",
      hiddenBelow: "md",
      cell: (row) =>
        row.kind === "sandbox" && row.lastRunAt ? (
          <span className="text-fg-muted" title={row.lastRunAt}>
            {formatRelativeTime(row.lastRunAt, now)}
          </span>
        ) : (
          <span className="text-fg-faint">No run yet</span>
        ),
    },
  ];
  return (
    <Page>
      <PageHeader
        title="Sandboxes"
        description="The agents you pushed. Open one to try it in its Playground."
        actions={
          <>
            <NewSandboxDialog
              projectId={model.projectId}
              projectName={projectName}
              ratelUrl={ratelUrl}
            />
            <CreateButton create={create} label={words.create} />
          </>
        }
      />
      <PageBody>
        <ProblemsCallout model={model} />
        <DataTable
          caption="Sandboxes"
          columns={columns}
          rows={[
            ...pending.map((row) => ({ kind: "pending" as const, ...row })),
            ...model.sandboxes.map((row) => ({ kind: "sandbox" as const, ...row })),
          ]}
          rowKey={(row) => (row.kind === "pending" ? `build:${row.buildId}` : row.name)}
          onRowOpen={(row) => router.push(row.href)}
          empty={
            <EmptyState
              icon={Box}
              title="No sandbox yet"
              description={
                create
                  ? words.emptyState
                  : "Push your agent with ratel push. New sandbox shows the three steps."
              }
              action={create ? <CreateButton create={create} label={words.create} /> : undefined}
            />
          }
        />
        <ProjectSecrets
          projectId={model.projectId}
          secrets={model.projectSecrets}
          canEdit={model.canEdit}
          now={now}
        />
      </PageBody>
    </Page>
  );
}

/** The wizard's button (`label`), or `Connect GitHub first` when no GitHub account is connected. */
function CreateButton({ create, label }: { create: SandboxCreateEntry; label: string }) {
  if (!create) return null;
  if (create.kind === "connect") {
    return (
      <a href={create.url} className={buttonVariants({ variant: "primary" })}>
        <GitFork aria-hidden />
        Connect GitHub first
      </a>
    );
  }
  return (
    <Link href={create.href} className={buttonVariants({ variant: "primary" })}>
      <Plus aria-hidden />
      {label}
    </Link>
  );
}
