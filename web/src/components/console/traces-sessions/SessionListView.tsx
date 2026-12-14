"use client";

import { StatusDot } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import type { Column } from "@ratel/design-system/data-table";
import { Panel, usePeek } from "@ratel/design-system/panel";
import { Pending } from "@ratel/design-system/pending";
import { DIMMING_REGION } from "@ratel/design-system/pending-reach";
import { Callout, EmptyState, Skeleton } from "@ratel/design-system/states";
import { SegmentedControl } from "@ratel/design-system/tabs";
import { useCopyToClipboard } from "@ratel/design-system/use-copy-to-clipboard";
import { ArrowRight, Check, Copy } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useAgentPageView } from "@/components/console/agent/PageContext";
import { SessionChatTranscript } from "@/components/console/session-chat/SessionChatView";
import { RelativeTime, TruncatedText } from "@/components/console/traces/cells";
import { useTraceNavigation } from "@/components/console/traces/navigation";
import { TraceFilterBar } from "@/components/console/traces/TraceFilterBar";
import { TracesEmpty } from "@/components/console/traces/TracesEmpty";
import { TracesListTable } from "@/components/console/traces/TracesListTable";
import { TracesTabLayout } from "@/components/console/traces/TracesTabLayout";
import { TracesTimePicker } from "@/components/console/traces/TracesTimePicker";
import type { RangePreset } from "@/lib/synthesis/dashboard";
import type { TraceFilterFacets } from "@/lib/synthesis/traces/trace-filters";
import {
  rollupFilterQuery,
  withoutFilters,
  withRangePreset,
} from "@/lib/synthesis/traces/v2/filters";
import { formatDuration, formatInteger, formatMoney } from "@/lib/synthesis/traces/v2/format";
import type {
  SessionListPage,
  SessionListRow,
  SessionStatus,
} from "@/lib/synthesis/traces/v2/sessions-list";
import type { TraceTimeWindow } from "@/lib/synthesis/traces/v2/time-range";
import {
  SESSION_ID_ATTRIBUTE,
  SESSION_ID_PROMPT,
  SESSIONS_FILTER_LABEL,
  SESSIONS_FILTER_PARAM,
  SESSIONS_FILTERS,
  type SessionsEmptyKind,
  type SessionsFilter,
  withSessionsFilter,
} from "@/lib/synthesis/traces-sessions/view";
import type { AskCopy } from "@/lib/views/project-profile/copy";
import { fetchSessionPanelChat } from "@/lib/views/session-chat/panel-client";
import type { SessionPanelChatResult } from "@/lib/views/session-chat/panel-route";
import { sessionTraceHref } from "@/lib/views/session-chat/peek";
import { TabSummary } from "./TabSummary";

export const SESSION_STATUS_LABEL: Readonly<Record<SessionStatus, string>> = {
  active: "Active",
  failed: "Failed",
  completed: "Completed",
};
const SESSION_STATUS_TONE = { active: "info", failed: "danger", completed: "success" } as const;

/** Reads the next page; the sessions route unless a test stubs it. */
/** `entities`: `cloud-project-entities`, so the next page keeps the Agent and MCP server filters (RC-790). */
export type LoadSessionListPage = (
  projectId: string,
  filter: SessionsFilter,
  cursor: string,
  search: string,
  entities?: boolean,
) => Promise<SessionListPage>;
/** Reads one session's chat for the Panel; the server action unless a test stubs it. */
export type LoadSessionPanelChat = (
  projectId: string,
  sessionId: string,
) => Promise<SessionPanelChatResult>;

export interface SessionListViewProps {
  projectId: string;
  /** The header's right side: Explore. */
  actions?: ReactNode;
  /** The tab's window (RTL-25): the list, the filters and the summary read it. */
  timeWindow: TraceTimeWindow;
  /** The latest session activity in any window, when this window is empty. */
  latestAt?: string | null;
  /** A wider preset that holds the latest session, when this window is empty. */
  widerPreset?: { id: RangePreset; label: string } | null;
  filter: SessionsFilter;
  rows: readonly SessionListRow[];
  nextCursor: string | null;
  /** The request's time, for relative times. */
  now: string;
  empty: SessionsEmptyKind | null;
  /**
   * The list did not load (its read failed or took too long). The summary and the filters still
   * show, as each part of the page loads on its own.
   */
  unavailable?: boolean;
  /** The project has a usable API key: the "no-telemetry" state then sends the first trace. */
  hasApiKey?: boolean;
  /** The property bar's values (RC-506); null hides the bar. */
  filterFacets?: TraceFilterFacets | null;
  /** `cloud-project-entities`: the bar has the Agent and MCP server filters (RC-790). */
  entities?: boolean;
  loadPage?: LoadSessionListPage;
  loadChat?: LoadSessionPanelChat;
  /**
   * What a session without a message reads as (ADR-0020, `firstMessageFallback`):
   * "Not captured" only when the words were turned off; an agent host's reads
   * "Agent run". Absent, "Not captured", as before.
   */
  emptyMessage?: string;
  /** What the side panel says once about missing messages (ADR-0020, `askCopy`); absent, as before. */
  askNote?: AskCopy | null;
  /** An agent host or a tool server (`readsAsRuns`): the side panel lists runs, not bubbles. */
  asRuns?: boolean;
}

/**
 * Traces, Sessions tab (RC-503, decisions
 * sessions-first and session-status): the first tab. One row per session,
 * newest last update first, in the table layout Turns shares (ID first). A
 * row opens the whole session as chat in the Panel.
 */
export function SessionListView(props: SessionListViewProps) {
  const { projectId, filter, empty } = props;
  const { search, pending, go, refresh } = useTraceNavigation();
  // What the agent reads of this page, and what it may do on it, as the member does.
  useAgentPageView(
    { filters: [{ field: "sessions", values: [filter] }] },
    {
      show_sessions: {
        title: "Show all or only failed sessions",
        description:
          "Switch the list between all sessions and the failed ones, as the All and Failed switch does.",
        params: { which: `One of ${SESSIONS_FILTERS.join(", ")}.` },
        run: (params) => {
          const which = SESSIONS_FILTERS.find((value) => value === params.which);
          if (!which) throw new Error(`Pick one of ${SESSIONS_FILTERS.join(", ")}.`);
          go((current) => withSessionsFilter(current, which));
          return which === "failed"
            ? "The list shows the failed sessions."
            : "The list shows all sessions.";
        },
      },
    },
  );
  return (
    <TracesTabLayout
      projectId={projectId}
      search={search}
      explore={props.actions}
      summary={
        <TabSummary
          projectId={projectId}
          tab="sessions"
          timeWindow={props.timeWindow}
          timeControl={<TracesTimePicker timeWindow={props.timeWindow} onSearchChange={go} />}
        />
      }
      filters={
        <div className="contents" data-sessions-filters>
          <SegmentedControl
            label="Show sessions"
            value={filter}
            onValueChange={(next) => go((current) => withSessionsFilter(current, next))}
            options={SESSIONS_FILTERS.map((value) => ({
              value,
              label: <span data-filter={value}>{SESSIONS_FILTER_LABEL[value]}</span>,
            }))}
          />
          {props.filterFacets ? (
            <TraceFilterBar
              tab="rollup"
              entities={props.entities}
              searchable={false}
              search={search}
              pending={pending}
              facets={props.filterFacets}
              onSearchChange={go}
            />
          ) : null}
        </div>
      }
    >
      {props.unavailable ? (
        // A failed read is a Callout in place; the rest of the page still works (DESIGN.md, Errors).
        <Callout
          tone="danger"
          title="The sessions did not load"
          action={
            <Button variant="secondary" size="sm" onClick={refresh}>
              Try again
            </Button>
          }
        >
          Reading the list took too long. The summary above still works.
        </Callout>
      ) : empty === "no-failed" ? (
        <div className="rounded-lg border border-line bg-raised" data-sessions-empty="no-failed">
          <EmptyState
            title="No failed sessions"
            description="No session ended on a failed run."
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => go((current) => withSessionsFilter(current, "all"))}
              >
                Show all sessions
              </Button>
            }
          />
        </div>
      ) : empty === "filtered" ? (
        <div className="rounded-lg border border-line bg-raised" data-sessions-empty="filtered">
          <EmptyState
            title="No sessions match"
            description="No session has a turn that matches these filters."
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  go((current) => withoutFilters("rollup", current, { entities: props.entities }))
                }
              >
                Clear filters
              </Button>
            }
          />
        </div>
      ) : empty === "no-sessions" ? (
        <div className="rounded-lg border border-line" data-sessions-empty="no-sessions">
          <NoSessionsEmpty projectId={projectId} />
        </div>
      ) : empty ? (
        <div className="rounded-lg border border-line bg-raised" data-sessions-empty={empty}>
          <TracesEmpty
            kind={empty}
            unit={empty === "outside-window" ? "sessions" : "runs"}
            projectId={projectId}
            hasApiKey={props.hasApiKey}
            latestAt={props.latestAt}
            onWiden={
              props.widerPreset
                ? {
                    label: `Show ${props.widerPreset.label.toLowerCase()}`,
                    run: () => go((current) => withRangePreset(current, props.widerPreset!.id)),
                  }
                : undefined
            }
          />
        </div>
      ) : (
        <SessionList
          // A new first page (another filter, or a refresh) starts the list again.
          key={`${filter}:${props.timeWindow.since}:${props.timeWindow.until}:${props.rows[0]?.id ?? ""}:${props.nextCursor ?? ""}`}
          {...props}
          search={search}
          pending={pending}
        />
      )}
    </TracesTabLayout>
  );
}

/**
 * Turns arrive, but none is part of a session (RC-752): point at Turns, name
 * the attribute that groups turns, and give a prompt a coding agent can apply.
 */
function NoSessionsEmpty({ projectId }: { projectId: string }) {
  const { copyStatus, copyToClipboard } = useCopyToClipboard();
  return (
    <EmptyState
      emblem
      title="No sessions yet"
      description={
        <>
          We see turns, but none of them is part of a session. Set{" "}
          <code className="font-mono text-xs text-fg">{SESSION_ID_ATTRIBUTE}</code> on every span of
          one conversation to group its turns into a session.
        </>
      }
      action={
        <Button
          variant="primary"
          onClick={() => void copyToClipboard(SESSION_ID_PROMPT)}
          data-copy-session-prompt
        >
          {copyStatus === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copyStatus === "copied"
            ? "Prompt copied"
            : copyStatus === "failed"
              ? "Copy failed"
              : "Copy prompt for your coding agent"}
        </Button>
      }
      secondary={
        <Link
          href={`/project/${encodeURIComponent(projectId)}/traces/turns`}
          className={buttonVariants({ variant: "secondary" })}
        >
          View turns
        </Link>
      }
    />
  );
}

function SessionList({
  projectId,
  filter,
  rows: firstRows,
  nextCursor: firstCursor,
  now,
  pending,
  search,
  entities = false,
  loadPage = fetchSessionListPage,
  loadChat = fetchSessionPanelChat,
  emptyMessage,
  askNote = null,
  asRuns = false,
}: SessionListViewProps & { pending: boolean; search: string }) {
  const peek = usePeek();
  const [rows, setRows] = useState<readonly SessionListRow[]>(firstRows);
  const [cursor, setCursor] = useState(firstCursor);
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  const loading = useRef(false);
  const sentinel = useRef<HTMLDivElement>(null);

  const loadMore = useCallback(() => {
    if (!cursor || loading.current) return;
    loading.current = true;
    setState("loading");
    loadPage(projectId, filter, cursor, search, entities)
      .then((page) => {
        const seen = new Set(rows.map((row) => row.id));
        setRows([...rows, ...page.items.filter((row) => !seen.has(row.id))]);
        setCursor(page.nextCursor);
        setState("idle");
      })
      .catch((error: unknown) => {
        console.error("session list next page failed", error);
        setState("failed");
      })
      .finally(() => {
        loading.current = false;
      });
  }, [cursor, entities, filter, loadPage, projectId, rows, search]);

  useEffect(() => {
    const node = sentinel.current;
    if (!node || !cursor || state === "failed" || typeof IntersectionObserver === "undefined")
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMore();
      },
      { rootMargin: "400px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [cursor, loadMore, state]);

  return (
    <section
      aria-label="Sessions"
      className={cn("flex flex-col gap-3", DIMMING_REGION)}
      aria-busy={pending || state === "loading" || undefined}
    >
      <Pending when={pending} reach="region" />
      <SessionListTable
        rows={rows}
        now={now}
        openId={peek.id}
        onOpen={(row) => peek.open(row.id)}
        emptyMessage={emptyMessage}
      />
      <div
        ref={sentinel}
        className="flex min-h-10 items-center justify-center gap-3 text-ui text-fg-muted"
        data-sessions-footer
      >
        {cursor ? (
          state === "failed" ? (
            <>
              The next sessions did not load.
              <Button variant="secondary" size="sm" onClick={loadMore}>
                Try again
              </Button>
            </>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              onClick={loadMore}
              disabled={state === "loading"}
              data-load-more
            >
              {state === "loading" ? "Loading…" : "Load more"}
            </Button>
          )
        ) : (
          <span data-sessions-end>
            {filter === "failed" ? "That is every failed session." : "That is every session."}
          </span>
        )}
      </div>
      <SessionListPanel
        projectId={projectId}
        rows={rows}
        openId={peek.id}
        loadChat={loadChat}
        onOpen={peek.open}
        onClose={peek.close}
        askNote={askNote}
        asRuns={asRuns}
      />
    </section>
  );
}

const NOT_CAPTURED = "Not captured";

/**
 * The Sessions columns: the conversation first, by its first message, then
 * how it ended, its size, when it started and was last active, and its ID.
 * A finished session says so quietly; a failed one in color.
 */
export function SessionListTable({
  rows,
  now,
  openId,
  onOpen,
  emptyMessage = NOT_CAPTURED,
}: {
  rows: readonly SessionListRow[];
  now: string;
  openId: string | null;
  onOpen: (row: SessionListRow) => void;
  /** What a session without a message reads as; "Not captured" by default. */
  emptyMessage?: string;
}) {
  const columns: Column<SessionListRow>[] = [
    {
      id: "first",
      header: "First message",
      // The flexible column: it takes the room left and truncates inside it.
      // A minimum, so the narrower columns never squeeze the conversation to an ellipsis.
      className: "w-full max-w-0 min-w-32 h-10",
      cell: (row) => <ConversationCell row={row} emptyMessage={emptyMessage} />,
    },
    {
      id: "status",
      header: "Status",
      hiddenBelow: "md",
      className: "whitespace-nowrap",
      cell: (row) =>
        row.status === "completed" ? (
          <span className="text-fg-subtle">{SESSION_STATUS_LABEL.completed}</span>
        ) : (
          <StatusDot
            tone={SESSION_STATUS_TONE[row.status]}
            label={SESSION_STATUS_LABEL[row.status]}
            className={cn(row.status === "failed" && "font-medium text-danger")}
          />
        ),
    },
    {
      id: "turns",
      header: "Turns",
      align: "right",
      hiddenBelow: "sm",
      // One turn is the usual case: only a longer conversation stands out.
      cell: (row) => (
        <span className={row.turns > 1 ? "font-medium text-fg" : "text-fg-faint"}>
          {formatInteger(row.turns)}
        </span>
      ),
    },
    {
      id: "duration",
      header: "Duration",
      align: "right",
      hiddenBelow: "md",
      className: "whitespace-nowrap text-fg-muted",
      cell: (row) => formatDuration(row.durationMs),
    },
    {
      id: "tokens",
      header: "Tokens",
      align: "right",
      hiddenBelow: "lg",
      className: "text-fg-muted",
      cell: (row) => formatInteger(row.tokens),
    },
    {
      id: "cost",
      header: "Cost",
      align: "right",
      hiddenBelow: "md",
      className: "text-fg-muted",
      cell: (row) => formatMoney(row.costUsd),
    },
    {
      id: "started",
      header: "Started",
      hiddenBelow: "lg",
      className: "whitespace-nowrap text-fg-muted",
      cell: (row) => <RelativeTime value={row.startedAt} now={now} />,
    },
    {
      id: "updated",
      header: "Last update",
      className: "whitespace-nowrap",
      cell: (row) => <RelativeTime value={row.lastActivityAt} now={now} />,
    },
  ];
  return (
    <TracesListTable
      caption="Sessions"
      idOf={(row: SessionListRow) => row.id}
      idLast
      columns={columns}
      rows={rows}
      rowKey={(row) => row.id}
      onRowOpen={onOpen}
      selectedKey={openId}
    />
  );
}

/** What was asked first and, when the conversation moved on, what was asked last. */
function ConversationCell({ row, emptyMessage }: { row: SessionListRow; emptyMessage: string }) {
  const last =
    row.lastTurn !== null && row.lastTurn.trim() !== row.firstMessage?.trim() ? row.lastTurn : null;
  return (
    <span className="flex min-w-0 items-center gap-2" data-session-status={row.status}>
      {/* The status column folds away on a phone, so an exception moves here. */}
      {row.status === "completed" ? null : (
        <StatusDot
          tone={SESSION_STATUS_TONE[row.status]}
          label={SESSION_STATUS_LABEL[row.status]}
          className={cn("shrink-0 md:hidden", row.status === "failed" && "font-medium text-danger")}
        />
      )}
      <span className={cn("min-w-0", last && "md:max-w-[55%] md:shrink-0")}>
        <TruncatedText
          text={row.firstMessage ?? emptyMessage}
          className={row.firstMessage ? "font-medium text-fg" : "text-fg-subtle"}
        />
      </span>
      {last ? (
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-fg-subtle max-md:hidden">
          <ArrowRight aria-hidden strokeWidth={1.5} className="size-3.5 shrink-0" />
          <span className="sr-only">Last turn: </span>
          <TruncatedText text={last} className="flex-1" />
        </span>
      ) : null}
    </span>
  );
}

/** The whole session as chat, beside the list, with the way to its replay and to each turn. */
export function SessionListPanel({
  projectId,
  rows,
  openId,
  loadChat,
  onOpen,
  onClose,
  askNote = null,
  asRuns = false,
}: {
  projectId: string;
  rows: readonly SessionListRow[];
  openId: string | null;
  loadChat: LoadSessionPanelChat;
  onOpen: (id: string) => void;
  onClose: () => void;
  askNote?: AskCopy | null;
  asRuns?: boolean;
}) {
  // Keep showing the last row while the Panel animates closed.
  const [lastId, setLastId] = useState(openId);
  if (openId && openId !== lastId) setLastId(openId);
  const shownId = openId ?? lastId;
  const index = rows.findIndex((row) => row.id === shownId);
  const row = index >= 0 ? rows[index]! : null;
  const [results, setResults] = useState<ReadonlyMap<string, SessionPanelChatResult>>(
    () => new Map(),
  );
  const result = row ? results.get(row.id) : undefined;

  useEffect(() => {
    if (!openId || !row || result) return;
    let live = true;
    loadChat(projectId, row.id)
      .catch((error: unknown): SessionPanelChatResult => {
        console.error("session panel chat load failed", error);
        return { ok: false, error: "This session could not be loaded. Try again." };
      })
      .then((next) => {
        if (live) setResults((current) => new Map(current).set(row.id, next));
      });
    return () => {
      live = false;
    };
  }, [openId, row, result, projectId, loadChat]);

  const step = (direction: 1 | -1) => {
    const next = rows[index + direction];
    if (next) onOpen(next.id);
  };

  return (
    <Panel
      open={openId !== null && row !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={row ? (row.firstMessage ?? `Session ${row.id.slice(0, 8)}`) : "Session"}
      subtitle={
        row
          ? `${SESSION_STATUS_LABEL[row.status]} · ${formatInteger(row.turns)} ${row.turns === 1 ? "turn" : "turns"} · ${formatDuration(row.durationMs)}`
          : undefined
      }
      onPrevious={index > 0 ? () => step(-1) : undefined}
      onNext={index >= 0 && index < rows.length - 1 ? () => step(1) : undefined}
    >
      {row ? (
        <SessionListPanelBody
          projectId={projectId}
          row={row}
          result={result}
          askNote={askNote}
          asRuns={asRuns}
          onRetry={() =>
            setResults((current) => new Map([...current].filter(([id]) => id !== row.id)))
          }
        />
      ) : null}
    </Panel>
  );
}

/** The Panel's body; `result` is undefined while the chat loads. */
export function SessionListPanelBody({
  projectId,
  row,
  result,
  onRetry,
  askNote = null,
  asRuns = false,
}: {
  projectId: string;
  row: SessionListRow;
  result: SessionPanelChatResult | undefined;
  onRetry: () => void;
  askNote?: AskCopy | null;
  asRuns?: boolean;
}) {
  return (
    <div className="flex flex-col gap-5" data-session-list-panel>
      <Link
        href={row.href}
        className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "self-start")}
        data-open-replay
      >
        Open session replay
        <ArrowRight aria-hidden />
      </Link>
      <dl className="grid grid-cols-3 gap-4">
        <div>
          <dt className="text-xs text-fg-subtle">Turns</dt>
          <dd className="text-sm text-fg tabular-nums">{formatInteger(row.turns)}</dd>
        </div>
        <div>
          <dt className="text-xs text-fg-subtle">Tokens</dt>
          <dd className="text-sm text-fg tabular-nums">{formatInteger(row.tokens)}</dd>
        </div>
        <div>
          <dt className="text-xs text-fg-subtle">Cost</dt>
          <dd className="text-sm text-fg tabular-nums">{formatMoney(row.costUsd)}</dd>
        </div>
      </dl>
      {result === undefined ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <span className="sr-only">Loading the conversation…</span>
          <Skeleton className="h-9 w-2/3 self-end rounded-lg" />
          <Skeleton className="h-14 w-3/4 rounded-lg" />
          <Skeleton className="h-9 w-1/2 self-end rounded-lg" />
        </div>
      ) : !result.ok ? (
        <Callout
          tone="danger"
          title={result.error}
          action={
            <Button size="sm" onClick={onRetry}>
              Try again
            </Button>
          }
        />
      ) : result.chat ? (
        <SessionChatTranscript
          chat={result.chat}
          askNote={askNote}
          asRuns={asRuns}
          turnHref={(turn) =>
            turn.traceId
              ? `/project/${encodeURIComponent(projectId)}/traces/${encodeURIComponent(turn.traceId)}`
              : sessionTraceHref(projectId, row.id, turn.turnIndex)
          }
        />
      ) : (
        <p className="text-sm text-fg-muted">
          This session has no finished turn yet. The replay shows it when one ends.
        </p>
      )}
    </div>
  );
}

async function fetchSessionListPage(
  projectId: string,
  filter: SessionsFilter,
  cursor: string,
  search: string,
  entities = false,
): Promise<SessionListPage> {
  // The next page reads the same property filters the first one did.
  const params = rollupFilterQuery(search, { entities });
  params.set(SESSIONS_FILTER_PARAM, filter);
  params.set("cursor", cursor);
  // RTL-25: and the same window.
  const current = new URLSearchParams(search.replace(/^\?/, ""));
  for (const name of ["range", "from", "to"]) {
    const value = current.get(name);
    if (value !== null) params.set(name, value);
  }
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/traces/sessions?${params.toString()}`,
  );
  const body = (await response.json()) as { ok: boolean; data?: SessionListPage; message?: string };
  if (!response.ok || !body.ok || !body.data)
    throw new Error(body.message ?? `session list page read failed (${response.status})`);
  return body.data;
}
