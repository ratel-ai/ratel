"use client";

import { Button } from "@ratel/design-system/button";
import { Textarea } from "@ratel/design-system/input";
import { toast } from "@ratel/design-system/toast";
import { useCopyToClipboard } from "@ratel/design-system/use-copy-to-clipboard";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { decideFixRequestAction } from "@/app/(console)/project/[projectId]/improvement/fixes/request-actions";
import type { FixStage } from "@/lib/agents/fix-requests/stage";
import type { FixRequestView, FixStageView } from "@/lib/agents/fix-requests/view";
import type { PublishTarget } from "@/lib/views/fix-requests/handoff";

/**
 * A fix's requests on Improvements (RTL-2302, `fixRequests`): the stage chip of a row, and in the
 * fix's panel the request that waits for a person (its question, evidence and Approve / Reject /
 * Provide input) with the past decisions. The same decision as the fix's card on Overview.
 *
 * A ready fix that Ratel does not apply asks for no approval: its one button copies the fix's prompt
 * for the person's coding agent and records the hand-off (who and when): the toast says "Sent to
 * your coding agent" and the stage is "Handed off", never "Applying". Its card's Dismiss and
 * Not now stay the member's own list and leave the request as it is.
 *
 * A tested Catalog prompt edit is approved and published in one act: its button says "Approve &
 * publish as vN", and its toast names the version that went live. A refused or failed publish
 * shows its reason and leaves the request open.
 */

type Handoff = { label: string; text: string };

const STAGE_WORDS: Record<FixStage, string | null> = {
  drafted: "Drafting",
  testing: "Testing",
  revising: "Revising",
  blocked: "Blocked",
  ready: "Ready",
  applying: "Applying",
  handed_off: "Handed off",
  shipped: null,
  measuring: "Measuring",
  archived: null,
};

/** The row's chip: "Needs you" when a request waits, else the stage of the work. */
export function FixStageChip({ view }: { view: FixStageView | undefined }) {
  if (!view) return null;
  const words = view.pendingRequest ? "Needs you" : STAGE_WORDS[view.stage];
  if (!words) return null;
  return (
    <span
      className={
        view.pendingRequest
          ? "shrink-0 rounded-full bg-accent/15 px-2 py-0.5 text-xs font-medium text-fg"
          : "shrink-0 rounded-full bg-fg/6 px-2 py-0.5 text-xs text-fg-muted"
      }
      data-fix-stage={view.stage}
      data-fix-needs-you={view.pendingRequest ? "" : undefined}
    >
      {words}
    </span>
  );
}

/**
 * The top of the fix's panel: what the fix asks of a person now, and what was decided before.
 * The example-first panel (RTL-2306) splits it: `decision` (the request and its buttons, at the
 * foot of the panel) and `history` (the past decisions, under Evidence and history). Its
 * verification note says the attention items there.
 */
export function FixRequestBlock({
  projectId,
  view,
  part = "all",
  handoff,
  publish = null,
}: {
  projectId: string;
  view: FixStageView;
  part?: "all" | "decision" | "history";
  /** What a hand-off copies (`handoffOf`). */
  handoff: Handoff;
  /** What an approval publishes (`publishTargetOf`): a Catalog prompt edit's next version. */
  publish?: PublishTarget | null;
}) {
  const pending = part === "history" ? null : view.pendingRequest;
  const past = part === "decision" ? [] : view.history.filter((row) => row.status !== "open");
  const attention = part === "all" ? view.attention : [];
  if (!pending && past.length === 0 && attention.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" data-fix-request-block={view.stage}>
      {pending ? (
        <PendingRequest
          projectId={projectId}
          request={pending}
          fixKey={view.key}
          handoff={handoff}
          publish={publish}
        />
      ) : null}
      {!pending && attention.length > 0 ? (
        <ul className="flex flex-col gap-1 text-ui text-fg-muted">
          {attention.map((item) => (
            <li key={item.code}>{item.text}</li>
          ))}
        </ul>
      ) : null}
      {past.length > 0 ? <History rows={past} /> : null}
    </section>
  );
}

function PendingRequest({
  projectId,
  request,
  fixKey,
  handoff,
  publish,
}: {
  projectId: string;
  request: FixRequestView;
  /** The fix as this page read it: a fix that moved since answers stale. */
  fixKey: string;
  handoff: Handoff;
  publish: PublishTarget | null;
}) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [giving, setGiving] = useState(false);
  const [input, setInput] = useState("");
  const { copyToClipboard } = useCopyToClipboard();

  const decide = (outcome: "approved" | "rejected" | "input_given" | "handed_off") =>
    startTransition(async () => {
      setError(null);
      const result = await decideFixRequestAction({
        projectId,
        requestId: request.id,
        outcome,
        expectedKey: fixKey,
        ...(outcome === "input_given" ? { input } : {}),
        ...(outcome === "approved" && publish ? { publish: true } : {}),
      });
      if (!result.ok) {
        setError(result.error);
        if (result.reason) router.refresh();
        return;
      }
      if (result.published) {
        toast({
          title: `Published as v${result.published.version}`,
          description: `${result.published.promptName} v${result.published.version} is live. Restore brings the old version back.`,
          tone: "success",
        });
      }
      // A hand-off applies nothing: the prompt went to the person's own coding agent.
      if (outcome === "handed_off") {
        toast({
          title: "Sent to your coding agent",
          description: "The prompt is on your clipboard. The fix is Handed off until it ships.",
          tone: "success",
        });
      }
      router.refresh();
    });

  // The prompt goes to the clipboard first: a hand-off is recorded only once it is copied.
  const handOff = () =>
    void copyToClipboard(handoff.text).then((copied) => {
      if (copied) decide("handed_off");
      else
        toast({
          title: "Couldn't copy the prompt",
          description: "Your browser blocked the clipboard. Try again.",
          tone: "danger",
        });
    });

  if (request.decision === "handoff") {
    return (
      <div
        className="flex flex-col gap-3 rounded-lg border border-accent/40 bg-accent/5 p-4"
        data-fix-request={request.id}
        data-fix-request-handoff=""
      >
        <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Needs you</p>
        <p className="text-sm text-fg">{request.question}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            className="rounded-full"
            loading={busy}
            onClick={handOff}
          >
            {handoff.label}
          </Button>
        </div>
        {error ? (
          <p role="alert" className="text-ui text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-accent/40 bg-accent/5 p-4"
      data-fix-request={request.id}
    >
      <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Needs you</p>
      <p className="text-sm text-fg">{request.question}</p>
      {request.evidence.length > 0 ? (
        <ul className="flex flex-col gap-1 text-ui text-fg-muted">
          {request.evidence.map((item) => (
            <li key={`${item.label}:${item.value ?? ""}`}>
              {item.label}
              {item.value ? <span className="text-fg"> · {item.value}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {giving ? (
        <Textarea
          aria-label="Your input"
          value={input}
          maxLength={4000}
          onChange={(event) => setInput(event.target.value)}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {request.decision === "approve" ? (
          <Button
            size="sm"
            variant="primary"
            className="rounded-full"
            loading={busy}
            data-action={publish ? "approve-publish" : "approve"}
            onClick={() => decide("approved")}
          >
            {publish ? `Approve & publish as v${publish.nextVersion}` : "Approve"}
          </Button>
        ) : giving ? (
          <Button
            size="sm"
            variant="primary"
            className="rounded-full"
            loading={busy}
            disabled={!input.trim()}
            onClick={() => decide("input_given")}
          >
            Send input
          </Button>
        ) : (
          <Button
            size="sm"
            variant="primary"
            className="rounded-full"
            onClick={() => setGiving(true)}
          >
            Provide input
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="rounded-full text-fg-muted"
          disabled={busy}
          onClick={() => decide("rejected")}
        >
          Reject
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-ui text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

const OUTCOME_WORDS: Record<string, string> = {
  approved: "Approved",
  rejected: "Rejected",
  input_given: "Input given",
  handed_off: "Handed off",
};

const CLOSE_WORDS: Record<string, string> = {
  obsolete: "Closed: the fix changed",
  fix_left_review: "Closed: the fix left review",
  withdrawn: "Withdrawn",
};

const VIA_WORDS: Record<string, string> = {
  ui: "in the console",
  mcp: "through MCP",
  slack: "in Slack",
};

/** The past decisions on the fix, newest first. */
function History({ rows }: { rows: readonly FixRequestView[] }) {
  return (
    <details className="text-ui text-fg-muted" data-fix-request-history={rows.length}>
      <summary className="cursor-pointer">Past decisions ({rows.length})</summary>
      <ul className="mt-2 flex flex-col gap-1">
        {rows.map((row) => (
          <li key={row.id}>
            {row.status === "resolved"
              ? `${OUTCOME_WORDS[row.outcome ?? ""] ?? "Decided"} by ${row.decidedBy?.name ?? row.decidedBy?.id ?? "someone"} ${VIA_WORDS[row.decidedBy?.via ?? "ui"] ?? ""} · ${formatDay(row.decidedBy?.at ?? row.createdAt)}`
              : `${CLOSE_WORDS[row.closeReason ?? ""] ?? "Closed"} · ${formatDay(row.closedAt ?? row.createdAt)}`}
            {row.input ? <span className="block text-fg">“{row.input}”</span> : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

function formatDay(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** A `?peek=` that names no fix any more: the link of a card whose fix changed or left. */
export function MissingFixNotice() {
  return (
    <p
      role="status"
      className="rounded-lg border border-line bg-fg/4 px-4 py-3 text-ui text-fg-muted"
      data-fix-missing=""
    >
      This fix changed or is gone. Its card may be out of date: the list shows the fixes as they are
      now.
    </p>
  );
}
