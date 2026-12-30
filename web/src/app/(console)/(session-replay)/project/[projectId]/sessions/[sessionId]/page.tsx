import { buttonVariants } from "@ratel/design-system/button-variants";
import { LinkPending } from "@ratel/design-system/link-pending";
import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { ChartGantt, MessagesSquare } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache, type ReactNode, Suspense } from "react";
import { loadTraceViewProps } from "@/app/(console)/project/[projectId]/traces/[traceId]/trace-v2";
import { SessionChatView } from "@/components/console/session-chat/SessionChatView";
import { SessionRunsView } from "@/components/console/session-chat/SessionRunsView";
import { SESSION_CRUMB, SessionSkeleton } from "@/components/console/session-chat/SessionSkeleton";
import { SessionTraceView } from "@/components/console/session-chat/SessionTraceView";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { projectCrumb } from "@/lib/console/crumbs";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { hallucinationDetectionEnabled } from "@/lib/readings/trace-signals/hallucinations/gate";
import { projectProfileFor } from "@/lib/readings/trace-signals/profile-store";
import type { ReadProfile } from "@/lib/readings/trace-signals/project-profile";
import { firstParam } from "@/lib/synthesis/traces/v2/filters";
import { runsListPath, sessionPageTitle } from "@/lib/synthesis/traces/v2/run-noun";
import { loadFixes } from "@/lib/views/fixes/load";
import {
  loadSessionFindings,
  trackBookmarks,
} from "@/lib/views/health/hallucinations/session-bookmarks";
import { askCopy, readsAsRuns } from "@/lib/views/project-profile/copy";
import { loadSessionChat } from "@/lib/views/session-chat/load";
import type { SessionChat } from "@/lib/views/session-chat/model";
import {
  type SessionPageView,
  sessionPageView,
  sessionTraceHref,
  traceViewTurn,
} from "@/lib/views/session-chat/peek";
import { loadSessionRuns } from "@/lib/views/session-chat/runs-load";
import type { SessionRuns } from "@/lib/views/session-chat/runs-model";
import { loadTurnTraceIds } from "@/lib/views/session-chat/turn-traces";
import { contentOptIn } from "@/lib/views/session-replay/runs";
import {
  listWhatIfRuns,
  loadWhatIfOptions,
  withSessionToolsFirst,
} from "@/lib/views/session-replay/what-if";

export const metadata = { title: "Session replay" };

/**
 * One session step by step (RC-144): each turn, model call, search and tool
 * call in order, what the context held at each model call, and why each tool
 * choice was good or bad. Read-only. Message text shows only for calls that
 * kept it, and only when the project's content opt-in is on; argument and
 * query text never shows.
 *
 * The page opens as a chat with its work lines and a side panel (RC-282);
 * "Trace" (`?view=trace&turn=<n>`, RC-314) shows a turn's full trace
 * waterfall. There is one replay (RC-524): the chat, its context inspector
 * open at load with the verdicts and What if… of the old step-by-step view
 * (`?view=steps` opens the chat).
 *
 * Synchronous: the page draws its header (the crumb at once; the title, the line under it and the
 * actions each in a small Suspense), then the body in its own, so a click shows the header before
 * any read.
 */
export default function SessionReplayPage({ params, searchParams }: SessionReplayPageProps) {
  const address = Promise.all([params, searchParams]).then(
    ([{ projectId, sessionId }, query]): SessionAddress => ({ projectId, sessionId, query }),
  );
  return (
    <Page>
      <ConsoleHeader
        crumbs={[projectCrumb(SESSION_CRUMB, undefined, "/traces")]}
        title={
          <Suspense fallback={<TextPlaceholder className="w-72" />}>
            {address.then((session) => (
              <SessionPart {...session} part="title" />
            ))}
          </Suspense>
        }
        description={
          <Suspense
            fallback={
              <>
                Session <TextPlaceholder className="w-48" />
              </>
            }
          >
            {address.then((session) => (
              <SessionPart {...session} part="description" />
            ))}
          </Suspense>
        }
        actions={
          <Suspense
            fallback={
              <>
                <span className="text-ui">
                  <TextPlaceholder className="w-20" />
                </span>
                <Skeleton className="h-7 w-20" />
              </>
            }
          >
            {address.then((session) => (
              <SessionPart {...session} part="actions" />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<SessionSkeleton />}>
        {address.then((session) => (
          <SessionPart {...session} part="body" />
        ))}
      </Suspense>
    </Page>
  );
}

type SessionQuery = {
  view?: string | string[];
  turn?: string | string[];
  trace?: string | string[];
  tab?: string | string[];
  span?: string | string[];
  focus?: string | string[];
};

type SessionReplayPageProps = {
  params: Promise<{ projectId: string; sessionId: string }>;
  searchParams: Promise<SessionQuery>;
};

type SessionAddress = { projectId: string; sessionId: string; query: SessionQuery };

/** What the page shows: its header's words and actions, and its body. */
type SessionPageParts = {
  title: ReactNode;
  description: ReactNode;
  actions: ReactNode;
  body: ReactNode;
};

/** One part of the page, from the read the header's parts and the body share. */
async function SessionPart({
  part,
  projectId,
  sessionId,
  query,
}: SessionAddress & { part: keyof SessionPageParts }) {
  return (await readSessionPage(projectId, sessionId, JSON.stringify(query)))[part];
}

/**
 * The session, once per request (React `cache`): the header's parts and the body each ask here.
 * Not found without a database, or for a session with no turn and no stored run.
 */
const readSessionPage = cache(
  async (projectId: string, sessionId: string, queryKey: string): Promise<SessionPageParts> => {
    const query = JSON.parse(queryKey) as SessionQuery;
    if (!(await dbConfigured())) notFound();
    const { project, organization } = await requireProjectScope(projectId);
    // RC-413: titled by the first ask.
    const header = (asks: readonly (string | null)[]) => ({
      title: sessionPageTitle(sessionId, asks),
      description: `Session ${sessionId}`,
    });
    const projectHref = `/project/${encodeURIComponent(project.id)}`;
    const sessionHref = `${projectHref}/sessions/${encodeURIComponent(sessionId)}`;
    const pageView = sessionPageView(query.view);
    if (pageView === "trace") {
      const loaded = await withStatementTimeout(
        async (db) => {
          const chat = await loadSessionChat(
            project.id,
            sessionId,
            { readContent: await contentOptIn(project.id, db) },
            db,
          );
          if (!chat) return null;
          return {
            chat,
            traces: await loadTurnTraceIds(
              project.id,
              chat.turns.map((turn) => turn.turnId),
              db,
            ),
          };
        },
        { operation: "session_trace_page" },
      );
      if (!loaded) return storedRuns(project.id, sessionId);
      const turns = loaded.chat.turns.map((turn) => ({
        turnIndex: turn.turnIndex,
        ask: turn.ask,
        traceIds: loaded.traces.get(turn.turnId) ?? [],
      }));
      const turnIndex = traceViewTurn(
        query.turn,
        turns.map((turn) => turn.turnIndex),
      );
      const runs = turns.find((turn) => turn.turnIndex === turnIndex)?.traceIds ?? [];
      const asked = firstParam(query.trace);
      const traceId = asked && runs.includes(asked) ? asked : (runs[0] ?? null);
      // The run reads with its own statement timeouts, outside the page's read.
      const trace = traceId
        ? await loadTraceViewProps(project.id, traceId, {
            listHref: runsListPath(`${projectHref}/traces`),
            compareHref: `${runsListPath(`${projectHref}/traces`)}?compare=${encodeURIComponent(traceId)}`,
            tab: firstParam(query.tab),
            spanId: firstParam(query.span) ?? null,
            profile: await projectProfileFor(project.id),
          })
        : null;
      return {
        ...header(turns.map((turn) => turn.ask)),
        actions: (
          <ViewLinks
            current="trace"
            sessionHref={sessionHref}
            traceHref={sessionTraceHref(project.id, sessionId, turnIndex ?? 1)}
          />
        ),
        body: (
          <PageBody wide>
            <SessionTraceView
              projectId={project.id}
              sessionId={sessionId}
              turns={turns}
              turnIndex={turnIndex}
              traceId={traceId}
              trace={trace}
            />
          </PageBody>
        ),
      };
    }
    // ADR-0020: null with nothing read yet, and the page reads as a chat.
    const profile = await projectProfileFor(project.id);
    // An agent host or a tool server: the conversation's runs, no person or reply bubbles.
    // With no stored spans for it, the chat below reads the session as before.
    const runs = readsAsRuns(profile) ? await readRuns(project.id, sessionId) : null;
    if (runs && runs.runs.length > 0) {
      return runsPage({
        projectId: project.id,
        sessionId,
        runs,
        profile,
        what: "of an agent calling your tools",
      });
    }
    const loaded = await withStatementTimeout(
      async (db) => {
        const readContent = await contentOptIn(project.id, db);
        const chat = await loadSessionChat(project.id, sessionId, { readContent }, db);
        if (!chat) return null;
        return { chat, readContent, runs: await listWhatIfRuns(project.id, sessionId, db) };
      },
      { operation: "session_chat_page" },
    );
    if (!loaded) return storedRuns(project.id, sessionId);
    const { chat } = loaded;
    // Behind `hallucinationDetection`: the session's hallucinations on the replay bar. A failed read leaves the replay as it was.
    const findings = (await hallucinationDetectionEnabled(organization).catch(() => false))
      ? await withStatementTimeout((db) => loadSessionFindings(db, project.id, sessionId), {
          operation: "session_hallucinations",
        }).catch(() => [])
      : [];
    const bookmarks = trackBookmarks(chat.segments, findings, firstParam(query.focus) ?? null);
    // Fixes read with their own statement timeouts, outside the page's read.
    const whatIf = {
      projectId: project.id,
      runs: loaded.runs,
      readContent: loaded.readContent,
      options: withSessionToolsFirst(
        await loadWhatIfOptions(
          project.id,
          async (id) => (await loadFixes({ projectId: id, organization, topics: false })).open,
        ),
        chatTools(chat),
      ),
    };
    const toCheck = chat.problems.length;
    return {
      ...header(chat.turns.map((turn) => turn.ask)),
      actions: (
        <>
          <span className="text-ui text-fg-muted tabular-nums">
            {toCheck > 0 ? `${toCheck} to check` : "Nothing to check"}
          </span>
          <ViewLinks
            current="chat"
            sessionHref={sessionHref}
            traceHref={sessionTraceHref(project.id, sessionId, chat.turns.at(-1)?.turnIndex ?? 1)}
          />
        </>
      ),
      body: (
        <PageBody wide>
          <SessionChatView
            projectId={project.id}
            chat={chat}
            settingsHref={`${projectHref}/settings`}
            synced
            whatIf={whatIf}
            bookmarks={bookmarks}
            askNote={askCopy(profile)}
          />
        </PageBody>
      ),
    };
  },
);

/** A session that no turn holds: its stored runs, as `get_session` answers. Not found with none. */
async function storedRuns(projectId: string, sessionId: string): Promise<SessionPageParts> {
  const runs = await readRuns(projectId, sessionId);
  if (runs.runs.length === 0) notFound();
  return runsPage({
    projectId,
    sessionId,
    runs,
    profile: await projectProfileFor(projectId),
    what: "in this session",
  });
}

function runsPage({
  projectId,
  sessionId,
  runs,
  profile,
  what,
}: {
  projectId: string;
  sessionId: string;
  runs: SessionRuns;
  profile: ReadProfile | null;
  /** What the runs are, after their count. */
  what: string;
}): SessionPageParts {
  const total = runs.runs.length + runs.hiddenRuns;
  return {
    title: `Conversation ${sessionId}`,
    description: `${total} ${total === 1 ? "run" : "runs"} ${what}`,
    actions: null,
    body: (
      <PageBody wide>
        <SessionRunsView projectId={projectId} runs={runs} note={askCopy(profile)} />
      </PageBody>
    ),
  };
}

function readRuns(projectId: string, sessionId: string): Promise<SessionRuns> {
  return withStatementTimeout((db) => loadSessionRuns(projectId, sessionId, db), {
    operation: "session_runs_page",
  });
}

/** The page's views; the current one is not a link. There is no step list (RC-524). */
function ViewLinks({
  current,
  sessionHref,
  traceHref,
}: {
  current: SessionPageView;
  sessionHref: string;
  traceHref: string;
}) {
  const views = [
    { view: "chat", label: "Conversation", href: sessionHref, icon: MessagesSquare },
    { view: "trace", label: "Trace", href: traceHref, icon: ChartGantt },
  ] as const;
  return (
    <>
      {views
        .filter((item) => item.view !== current)
        .map((item) => (
          <Link
            key={item.view}
            href={item.href}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
            data-session-view={item.view}
          >
            <item.icon aria-hidden />
            {item.label}
            <LinkPending reach="body" />
          </Link>
        ))}
    </>
  );
}

/** The tools the session searched for or called, in the order it first met them: What if… offers them first. */
function chatTools(chat: SessionChat): string[] {
  const out = new Set<string>();
  for (const segment of chat.segments) {
    if (segment.kind === "search") for (const hit of segment.hits) out.add(hit);
    if (segment.kind === "tool_call") out.add(segment.label);
  }
  return [...out];
}
