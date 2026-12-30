"use client";

import { IconButton } from "@ratel/design-system/button";
import { Panel } from "@ratel/design-system/panel";
import { Skeleton } from "@ratel/design-system/states";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  Suspense,
  useContext,
  useEffect,
  useState,
  useTransition,
} from "react";
import { NO_CAUSE_LABEL } from "@/components/console/sentiment/copy";
import { NO_SHARED_ISSUE, RestTasks } from "@/components/console/sentiment/ReasonIssueBars";
import { RootCauseDetail } from "@/components/console/sentiment/RootCauseDetail";
import { type PanelTurn, useTurnPanel } from "@/components/console/turn-panel/useTurnPanel";
import type { IssuesByReason } from "@/lib/views/health/task-issues/reason-issues";
import type { RootCauseIssues } from "@/lib/views/health/task-issues/root-cause-issues";
import { CAUSE_LABEL } from "@/lib/views/traces/sentiment/page-kinds";
import {
  type ReasonGroupView,
  restKey,
  rootCauseKey,
} from "@/lib/views/traces/sentiment/page-links";
import {
  ROOT_CAUSE_PEEK,
  ROOT_CAUSES_PARAM,
  withoutRootCauses,
} from "@/lib/views/traces/sentiment/page-paths";

/** What the host gives its links and its panel: open the analysis, and whether it is loading. */
const OpenRootCauses = createContext<{ open: (href: string) => void; loading: boolean } | null>(
  null,
);

/** A link into Root cause analysis: inside a host page it opens the panel there at once; elsewhere it is a link. */
export function RootCauseLink({ href, onClick, ...rest }: ComponentProps<typeof Link>) {
  const open = useContext(OpenRootCauses)?.open;
  return (
    <Link
      {...rest}
      href={href}
      scroll={false}
      onClick={(event) => {
        onClick?.(event);
        if (!open || event.defaultPrevented) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        open(String(href));
      }}
    />
  );
}

/**
 * Root cause analysis over its host page (Agent health, Sentiment analysis): the page, with its
 * links into the analysis, and the panel (`RootCausesPanel`). A link opens the panel at once,
 * which fills when the server has read it. The panel is a slot, so a page may draw it in its own
 * Suspense and never wait for the analysis.
 */
export function RootCausesHost({ panel, children }: { panel: ReactNode; children: ReactNode }) {
  const router = useRouter();
  const [loading, startLoading] = useTransition();
  return (
    <OpenRootCauses.Provider
      value={{
        open: (href) => startLoading(() => router.push(href, { scroll: false })),
        loading,
      }}
    >
      {children}
      {panel}
    </OpenRootCauses.Provider>
  );
}

/**
 * Root cause analysis as a panel: the reasons and their root causes, then, in the same panel, one
 * root cause, then one of its turns. What is open is in the address. Opening another of the
 * host's panels lets it go.
 */
export function RootCausesPanel({
  content,
  groups,
  subtitle,
  now,
  turn,
  issues = null,
  reasonIssues = null,
  otherParam,
  title = "Root cause analysis",
  closeOnOutsideClick = false,
}: {
  /** The analysis, read on the server; null while the address does not open it or it loads. */
  content: ReactNode | null;
  groups: readonly ReasonGroupView[];
  subtitle: string;
  now: string;
  turn: PanelTurn | null;
  /** The issues each root cause opens on the host page; absent, no cause links to one. */
  issues?: Promise<RootCauseIssues | null> | null;
  /** The issues behind each reason; absent, a reason has no list of tasks without an issue. */
  reasonIssues?: Promise<IssuesByReason | null> | null;
  /** The parameter of the host page's own panel. */
  otherParam: string;
  /** The panel's name on its list: "Details of tasks" on Agent health. */
  title?: string;
  /** Close on a click on the page outside it (Escape always closes it). */
  closeOnOutsideClick?: boolean;
}) {
  const pathname = usePathname() ?? "";
  const search = useSearchParams();
  const loading = useContext(OpenRootCauses)?.loading ?? false;
  const open = search?.get(ROOT_CAUSES_PARAM) === "1";
  const other = search?.get(otherParam) ?? null;
  // The host's own panel when this one opened; another one since then takes over.
  const [opened, setOpened] = useState({ open, other });
  if (opened.open !== open) setOpened({ open, other });
  const replaced = open && opened.open && other !== null && opened.other !== other;

  const peekId = open ? (search?.get(ROOT_CAUSE_PEEK) ?? null) : null;
  const entries = groups.flatMap((group) =>
    group.rows.map((row) => ({ group, row, key: rootCauseKey(group, row) })),
  );
  const index = entries.findIndex((entry) => entry.key === peekId);
  const entry = index >= 0 ? entries[index] : undefined;
  // A reason's tasks that no issue explains, opened from its bar.
  const rest = reasonIssues ? groups.find((group) => restKey(group) === peekId) : undefined;
  const label = rest
    ? `${rest.label}: ${NO_SHARED_ISSUE.toLowerCase()}`
    : entry
      ? entry.row.cause
        ? CAUSE_LABEL[entry.row.cause]
        : NO_CAUSE_LABEL
      : title;
  const panel = useTurnPanel({ turn: open ? turn : null, openId: peekId, backLabel: label });
  const inTurn = open && panel.inTurn;

  const replace = (query: string) =>
    window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
  const close = () => replace(withoutRootCauses(window.location.search));
  useEffect(() => {
    if (replaced) close();
  });
  /** Another root cause, or back to the list with null; no server round trip. */
  const show = (key: string | null) => {
    const query = new URLSearchParams(window.location.search);
    if (key) query.set(ROOT_CAUSE_PEEK, key);
    else query.delete(ROOT_CAUSE_PEEK);
    replace(query.toString());
  };
  const step = (by: 1 | -1) => {
    const next = entries[index + by];
    if (next) show(next.key);
  };
  return (
    <Panel
      open={(open || loading) && !replaced}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      size="wide"
      closeOnOutsideClick={closeOnOutsideClick}
      title={
        inTurn ? (
          panel.title
        ) : entry || rest ? (
          <span className="flex min-w-0 items-center gap-2">
            <IconButton
              label={`Back to ${title}`}
              size="icon-sm"
              icon={<ArrowLeft />}
              onClick={() => show(null)}
              data-root-cause-back=""
            />
            <span className="truncate">{label}</span>
          </span>
        ) : (
          label
        )
      }
      subtitle={inTurn || entry || rest || !subtitle ? undefined : subtitle}
      actions={inTurn ? panel.actions : null}
      onPrevious={!inTurn && entry && index > 0 ? () => step(-1) : undefined}
      onNext={!inTurn && entry && index < entries.length - 1 ? () => step(1) : undefined}
    >
      {inTurn ? (
        panel.body
      ) : entry ? (
        <RootCauseDetail
          group={entry.group}
          row={entry.row}
          now={now}
          issues={issues}
          onOpenTurn={panel.onOpen}
        />
      ) : rest && reasonIssues ? (
        <Suspense fallback={<Skeleton className="h-56" />}>
          <RestTasks issues={reasonIssues} group={rest} now={now} onOpenTurn={panel.onOpen} />
        </Suspense>
      ) : content && open ? (
        <div
          className={loading ? "opacity-60 transition-opacity duration-160" : undefined}
          data-root-causes=""
        >
          {content}
        </div>
      ) : (
        <div className="flex flex-col gap-4" aria-busy="true">
          <Skeleton className="h-24" />
          <Skeleton className="h-40" />
          <Skeleton className="h-56" />
        </div>
      )}
    </Panel>
  );
}
