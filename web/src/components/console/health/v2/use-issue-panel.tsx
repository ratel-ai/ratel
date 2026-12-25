"use client";

import { Panel, usePeek } from "@ratel/design-system/panel";
import { type ReactNode, useEffect, useState } from "react";
import { SIGNAL_OPEN_EVENT, signalAnchorFromHash } from "@/components/console/health/anchors";
import { IssueDetail } from "@/components/console/health/v2/IssueDetail";
import type { ExamplesCache } from "@/components/console/health/v2/IssueExamples";
import {
  ISSUE_TONE_LABEL,
  type IssueRow,
  issuePeek,
  peekedIssue,
  rowOfIssue,
} from "@/lib/views/health/issue-rows";

const SIGNAL_PREFIX = "signal-";

/**
 * The Panel of an issue list (`?peek=issue:<id>`): `j` and `k` step through `rows` while it is
 * open, and a `#signal-<id>` link opens the row it names.
 */
export function useIssuePanel({
  projectId,
  rows,
  examplesAllowed,
  upgradeHref,
  lockedPlan,
  actions = null,
  memberArchive = null,
  tracesFirst = false,
  closeOnOutsideClick = false,
  peekOf = (id) => id,
  order,
  lead,
}: {
  projectId: string;
  /** In the order the reader steps through them. */
  rows: readonly IssueRow[];
  examplesAllowed: boolean;
  upgradeHref: string | null;
  lockedPlan: string | null;
  /** Buttons in the Panel's header for the open row (Archive, `sessionIssues`). */
  actions?: ((row: IssueRow) => ReactNode) | null;
  /** Archive one tool of a row of several from its Panel (`sessionIssues`); `gone` are those archived and not yet read again. */
  memberArchive?: {
    gone: ReadonlySet<string>;
    onArchive: (row: IssueRow, memberId: string) => void;
  } | null;
  /** The issue's traces right under what to do (`sessionIssues`). */
  tracesFirst?: boolean;
  /** Close on a click on the page outside the Panel (`sessionIssues`). */
  closeOnOutsideClick?: boolean;
  /** Where another list's id opens one of these rows, that row's `?peek=`; else the id itself. */
  peekOf?: (id: string | null) => string | null;
  /** Every `?peek=` of the list in its order, when it has more than `rows` to step through. */
  order?: readonly string[];
  /** Shown over the row's own Panel, which stays as it is: what the row does to the window's tasks. */
  lead?: (row: IssueRow) => ReactNode;
}): {
  open: (row: IssueRow, turns?: boolean) => void;
  /** Open the Panel on one issue (`trace_signals.id`) of its row. */
  openIssue: (signalId: string) => void;
  close: () => void;
  openRow: IssueRow | null;
  /** The open row's place in `rows`; -1 without one. */
  openIndex: number;
  panel: ReactNode;
} {
  const peek = usePeek();
  const openPeek = peek.open;
  const openId = peekedIssue(peekOf(peek.id));
  const openRow = rowOfIssue(rows, openId);
  const openIndex = openRow ? rows.indexOf(openRow) : -1;
  const [fromTurns, setFromTurns] = useState<string | null>(null);
  // Keep the last row's body, on the member it was open on, while the panel animates out.
  const [shownRow, setShownRow] = useState<IssueRow | null>(openRow);
  const [shownId, setShownId] = useState<string | null>(openId);
  if (openRow && openRow !== shownRow) setShownRow(openRow);
  if (openId && openRow && openId !== shownId) setShownId(openId);
  // One cache for the page view: reopening an issue does not read its turns again.
  const [cache] = useState<ExamplesCache>(() => new Map());

  // A link that names one issue (`#signal-<id>`): open its row, on the member it names.
  useEffect(() => {
    const follow = (anchor: string | null) => {
      if (!anchor?.startsWith(SIGNAL_PREFIX)) return;
      const id = anchor.slice(SIGNAL_PREFIX.length);
      if (!rowOfIssue(rows, id)) return;
      openPeek(issuePeek(id));
    };
    const onHash = () => follow(signalAnchorFromHash(window.location.hash));
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      follow(typeof detail === "string" ? detail : null);
    };
    onHash();
    window.addEventListener("hashchange", onHash);
    window.addEventListener(SIGNAL_OPEN_EVENT, onRequest);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener(SIGNAL_OPEN_EVENT, onRequest);
    };
  }, [rows, openPeek]);

  const open = (row: IssueRow, turns = false) => {
    setFromTurns(turns ? row.key : null);
    peek.open(row.peek);
  };
  const steps = order ?? rows.map((row) => row.peek);
  const at = openRow ? steps.indexOf(openRow.peek) : -1;
  const step = (by: 1 | -1) => {
    const next = steps[at + by];
    if (!next) return;
    setFromTurns(null);
    peek.open(next);
  };

  const panel = (
    <Panel
      open={openRow !== null}
      onOpenChange={(next) => {
        if (!next) peek.close();
      }}
      title={shownRow?.title ?? "Issue"}
      subtitle={
        shownRow
          ? `${ISSUE_TONE_LABEL[shownRow.tone]} · ${shownRow.figure.display} ${shownRow.figure.caption}`
          : undefined
      }
      closeOnOutsideClick={closeOnOutsideClick}
      onPrevious={at > 0 ? () => step(-1) : undefined}
      onNext={at >= 0 && at < steps.length - 1 ? () => step(1) : undefined}
      {...(actions && openRow ? { actions: actions(openRow) } : {})}
    >
      {shownRow ? (lead?.(shownRow) ?? null) : null}
      {shownRow ? (
        <IssueDetail
          key={`${shownRow.key}:${shownId ?? ""}`}
          projectId={projectId}
          row={shownRow}
          initialMemberId={shownId}
          examplesAllowed={examplesAllowed}
          upgradeHref={upgradeHref}
          lockedPlan={lockedPlan}
          focusExamples={fromTurns === shownRow.key}
          cache={cache}
          tracesFirst={tracesFirst}
          archiveMember={
            memberArchive
              ? {
                  gone: memberArchive.gone,
                  onArchive: (id) => memberArchive.onArchive(shownRow, id),
                }
              : null
          }
        />
      ) : null}
    </Panel>
  );
  return {
    open,
    openIssue: (signalId) => openPeek(issuePeek(signalId)),
    close: peek.close,
    openRow,
    openIndex,
    panel,
  };
}
