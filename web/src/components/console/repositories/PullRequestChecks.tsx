"use client";

import { Badge, type Tone } from "@ratel/design-system/badge";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Section } from "@ratel/design-system/section";
import { EmptyState } from "@ratel/design-system/states";
import { GitPullRequest } from "lucide-react";
import Link from "next/link";
import type { PullRequestCheckView } from "@/lib/views/repositories";

type Repository = { repositoryId: number; fullName: string };

const STATE: Record<PullRequestCheckView["state"], { label: string; tone: Tone }> = {
  waiting_image: { label: "Waiting for the image", tone: "info" },
  running: { label: "Running", tone: "info" },
  done: { label: "Done", tone: "success" },
  skipped: { label: "Skipped", tone: "neutral" },
  timed_out: { label: "Timed out", tone: "warning" },
  failed: { label: "Failed", tone: "danger" },
};

/**
 * The newest pull request checks of each linked repository: the pull request at its head commit,
 * the state, why, the evals the check chose, and a link that compares the two runs of each eval.
 * Read-only. Names, states and links only: no row content and no trace content.
 */
export function PullRequestChecks({
  repositories,
  checks,
}: {
  repositories: readonly Repository[];
  checks: readonly PullRequestCheckView[];
}) {
  if (repositories.length === 0) return null;
  return (
    <>
      {repositories.map((repository) => (
        <Section
          key={repository.repositoryId}
          title={
            repositories.length > 1 ? `Pull requests · ${repository.fullName}` : "Pull requests"
          }
          description="Ratel runs the evals of a sandbox that a change touches, before and after it."
        >
          <DataTable
            caption={`Pull request checks of ${repository.fullName}`}
            columns={columnsFor(repository)}
            rows={checks.filter((check) => check.repositoryId === repository.repositoryId)}
            rowKey={(row) => row.id}
            empty={
              <EmptyState
                icon={GitPullRequest}
                title="No pull request checks yet"
                description="A check starts when a pull request opens or gets a new commit."
              />
            }
          />
        </Section>
      ))}
    </>
  );
}

function columnsFor(repository: Repository): readonly Column<PullRequestCheckView>[] {
  return [
    {
      id: "pull_request",
      header: "Pull request",
      width: "10rem",
      cell: (row) => (
        <span className="flex items-center gap-1.5 text-ui">
          <a
            href={`https://github.com/${repository.fullName}/pull/${row.pullRequest}`}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-fg hover:underline"
          >
            #{row.pullRequest}
          </a>
          <span className="text-fg-subtle">at</span>
          <code translate="no" className="font-mono text-xs text-fg-muted" title={row.headSha}>
            {row.headSha.slice(0, 7)}
          </code>
        </span>
      ),
    },
    {
      id: "state",
      header: "State",
      width: "11rem",
      cell: (row) => (
        <div className="flex flex-col items-start gap-1">
          <Badge tone={STATE[row.state].tone} className="w-fit whitespace-nowrap">
            {STATE[row.state].label}
          </Badge>
          {row.reason ? <span className="text-xs text-fg-muted">{row.reason}</span> : null}
        </div>
      ),
    },
    {
      id: "evals",
      header: "Evals",
      cell: (row) => {
        const evals = selectedEvals(row);
        if (evals.length === 0)
          return <span className="text-xs text-fg-subtle">None selected</span>;
        return (
          <ul className="flex flex-col gap-1 text-ui">
            {evals.map(({ id, name, run }) => (
              <li key={id} className="flex flex-wrap items-center gap-x-2">
                <span className="text-fg">{name}</span>
                {run?.compareHref ? (
                  <Link href={run.compareHref} className="text-xs text-fg-muted hover:underline">
                    Compare
                  </Link>
                ) : null}
                {run?.error ? <span className="text-xs text-fg-subtle">{run.error}</span> : null}
              </li>
            ))}
          </ul>
        );
      },
    },
    {
      id: "at",
      header: "Started",
      width: "10rem",
      cell: (row) => (
        <time
          dateTime={row.createdAt}
          className="whitespace-nowrap text-xs text-fg-muted tabular-nums"
        >
          {row.createdAt.slice(0, 16).replace("T", " ")} UTC
        </time>
      ),
    },
  ];
}

/** Each selected eval with its runs, then any run of an eval that the selection does not name. */
function selectedEvals(check: PullRequestCheckView) {
  const runs = new Map(check.runs.map((run) => [run.evalId, run]));
  const named = new Set(check.evals.map(({ id }) => id));
  return [
    ...check.evals.map(({ id, name }) => ({ id, name, run: runs.get(id) })),
    ...check.runs
      .filter(({ evalId }) => !named.has(evalId))
      .map((run) => ({ id: run.evalId, name: run.eval, run })),
  ];
}
