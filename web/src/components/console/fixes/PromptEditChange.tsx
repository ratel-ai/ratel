"use client";

import { Button } from "@ratel/design-system/button";
import { CopyButton } from "@ratel/design-system/code";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  openPromptEditPullRequestAction,
  publishPromptEditAction,
  redraftPromptEditAction,
  restorePromptEditAction,
} from "@/app/(console)/project/[projectId]/improvement/fixes/prompt-edit-actions";
import type { PromptEditDetail } from "@/lib/views/fixes/types";
import { diffLines } from "@/lib/views/prompt-edits/domain/edit";

/**
 * A proposed prompt edit in its fix's panel (RTL-2303, `fixRequests`): the change as a line diff
 * from the exact base version to the candidate, the failed runs it stands on, and the explicit
 * actions: Publish (a Catalog prompt), Open pull request (a prompt in code), Restore after a
 * publish, and Draft again when the live prompt moved. Nothing goes live without a click here or
 * the same MCP call.
 */

const TRACES_SHOWN = 5;
const ERRORS_SHOWN = 3;

export function PromptEditChange({
  fixId,
  detail,
  projectId,
}: {
  fixId: string;
  detail: PromptEditDetail;
  projectId?: string;
}) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const run = (
    action: typeof publishPromptEditAction,
    done: (status: string, prUrl?: string | null) => string,
  ) =>
    startTransition(async () => {
      if (!projectId) return;
      setError(null);
      setNotice(null);
      const result = await action({ projectId, fixId });
      if (!result.ok) {
        setError(result.error);
        router.refresh();
        return;
      }
      setNotice(done(result.status, result.prUrl));
      router.refresh();
    });

  const nextVersion =
    detail.liveVersion !== null ? `v${detail.liveVersion + 1}` : "the next version";
  const canPublish = detail.target === "catalog" && detail.status === "ready" && !detail.baseMoved;
  const canOpenPullRequest =
    detail.target === "code" && (detail.status === "ready" || detail.status === "blocked");
  const canRedraft =
    detail.baseMoved || detail.status === "failed" || detail.status === "budget_refused";

  return (
    <section className="flex flex-col gap-3" data-prompt-edit={detail.proposalId}>
      <header className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h3 className="text-ui font-semibold text-fg">Proposed change</h3>
        <span className="text-xs text-fg-muted" data-prompt-edit-versions="">
          {detail.promptName} · {detail.baseLabel} → {detail.candidateLabel}
        </span>
        {detail.promptHref ? (
          <Link href={detail.promptHref} className={`${LINK} ml-auto`}>
            Open the prompt
            <ArrowUpRight aria-hidden className="size-3" />
          </Link>
        ) : null}
      </header>

      {detail.baseMoved ? (
        <Notice tone="warning" data="base-moved">
          The live prompt changed since this draft (live v{detail.liveVersion}). Draft the change
          again on the live version.
        </Notice>
      ) : null}
      {detail.blockedReason ? (
        <Notice tone="warning" data="blocked">
          {detail.blockedReason}
        </Notice>
      ) : null}

      {detail.candidateText ? (
        <Diff before={detail.baseText} after={detail.candidateText} />
      ) : (
        <p className="text-ui text-fg-muted">{detail.summary || "No change was drafted."}</p>
      )}
      {detail.candidateText && detail.summary ? (
        <p className="text-xs text-fg-subtle">{detail.summary}</p>
      ) : null}

      <Evidence detail={detail} />

      <div className="flex flex-wrap items-center gap-2">
        {canPublish ? (
          <Button
            size="sm"
            variant="primary"
            className="rounded-full"
            loading={busy}
            data-action="publish"
            onClick={() =>
              run(
                publishPromptEditAction,
                () => `Published as ${nextVersion}. The SDK reads it on its next check.`,
              )
            }
          >
            Publish as {nextVersion}
          </Button>
        ) : null}
        {canOpenPullRequest ? (
          <Button
            size="sm"
            variant="primary"
            className="rounded-full"
            loading={busy}
            data-action="pull-request"
            onClick={() =>
              run(
                openPromptEditPullRequestAction,
                (_status, url) => `Pull request opened: ${url ?? ""}`,
              )
            }
          >
            Open pull request
          </Button>
        ) : null}
        {detail.prUrl ? (
          <a href={detail.prUrl} target="_blank" rel="noreferrer" className={LINK}>
            Open the pull request
            <ArrowUpRight aria-hidden className="size-3" />
          </a>
        ) : null}
        {detail.publishedVersion ? (
          <span className="text-xs text-fg-muted" data-published={detail.publishedVersion}>
            Published as v{detail.publishedVersion}
            {detail.liveVersion !== null && String(detail.liveVersion) !== detail.publishedVersion
              ? ` · the live prompt is v${detail.liveVersion} now`
              : ""}
          </span>
        ) : null}
        {detail.restoreVersion !== null ? (
          <Button
            size="sm"
            variant="secondary"
            className="rounded-full"
            loading={busy}
            data-action="restore"
            onClick={() =>
              run(
                restorePromptEditAction,
                () => `Restored v${detail.restoreVersion} as a new version.`,
              )
            }
          >
            Restore v{detail.restoreVersion}
          </Button>
        ) : null}
        {canRedraft ? (
          <Button
            size="sm"
            variant="secondary"
            className="rounded-full"
            loading={busy}
            data-action="redraft"
            onClick={() => run(redraftPromptEditAction, () => "A new draft is queued.")}
          >
            Draft again
          </Button>
        ) : null}
        {detail.candidateText ? (
          <CopyButton text={detail.candidateText} label="Copy the proposed prompt" />
        ) : null}
      </div>
      {detail.target === "catalog" && detail.status === "ready" ? (
        <p className="text-xs text-fg-subtle">
          The live prompt does not change until you publish. You can restore {detail.baseLabel}{" "}
          after.
        </p>
      ) : null}
      {notice ? <p className="text-xs text-fg-muted">{notice}</p> : null}
      {error ? (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

const LINK =
  "inline-flex shrink-0 items-center gap-1 rounded-md text-xs text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus";

/** The lines of the base and the candidate: removed in red, added in green, the rest as is. */
function Diff({ before, after }: { before: string; after: string }) {
  const rows = diffLines(before, after);
  return (
    <pre
      className="max-h-96 overflow-auto rounded-lg border border-line bg-raised px-3 py-2 text-xs leading-5"
      data-prompt-diff=""
    >
      {rows.map((row, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows are a fixed list.
          key={index}
          data-diff-row={row.type}
          className={
            row.type === "add"
              ? "bg-success-subtle text-fg"
              : row.type === "del"
                ? "bg-danger-subtle text-fg-muted line-through"
                : "text-fg-muted"
          }
        >
          <span aria-hidden className="mr-2 select-none text-fg-subtle">
            {row.type === "add" ? "+" : row.type === "del" ? "−" : " "}
          </span>
          {row.text || " "}
        </div>
      ))}
    </pre>
  );
}

/** The failed runs the draft stands on, and whether their prompt version is known or inferred. */
function Evidence({ detail }: { detail: PromptEditDetail }) {
  const { evidence } = detail;
  return (
    <div className="flex flex-col gap-1.5 text-ui text-fg-muted" data-prompt-evidence="">
      <p>
        {evidence.failedRuns} failed {evidence.failedRuns === 1 ? "run" : "runs"} in the last{" "}
        {evidence.windowDays} days used {detail.promptName} {detail.baseLabel} and failed the same
        way: <span className="text-fg">{detail.pattern}</span>
      </p>
      <p
        className="text-xs text-fg-subtle"
        data-version-verified={evidence.verified ? "" : undefined}
      >
        {evidence.verified
          ? "Each run named this prompt version."
          : "Version inferred: the runs do not name their prompt version, so it is the one that was live when they ran."}
      </p>
      {evidence.traces.length > 0 ? (
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {evidence.traces.slice(0, TRACES_SHOWN).map((trace) => (
            <Link key={trace.id} href={trace.href} className={LINK}>
              {trace.id.slice(0, 12)}
              <ArrowUpRight aria-hidden className="size-3" />
            </Link>
          ))}
        </div>
      ) : null}
      {evidence.errors.length > 0 ? (
        <ul className="flex flex-col gap-0.5 text-xs">
          {evidence.errors.slice(0, ERRORS_SHOWN).map((item) => (
            <li key={item} className="truncate">
              {item}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Notice({
  tone,
  data,
  children,
}: {
  tone: "warning";
  data: string;
  children: React.ReactNode;
}) {
  return (
    <p
      className="flex items-start gap-2 text-ui text-fg"
      data-prompt-notice={data}
      data-tone={tone}
    >
      <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-warning" />
      {children}
    </p>
  );
}
