import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { and, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { SaveAsEvalCase } from "@/components/console/evals/SaveAsEvalCase";
import { RunToTest } from "@/components/console/tasks/RunToTest";
import { TurnSkeleton } from "@/components/console/traces/TracesSkeletons";
import {
  TurnDetailView,
  TurnHeader,
  TurnNavLinks,
  TurnSummary,
  turnTitle,
} from "@/components/console/traces/TurnDetailView";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { traceTurns } from "@/lib/ledger/schema";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { evalsEnabledForProject } from "@/lib/views/evals/gate";
import { contentOptIn } from "@/lib/views/session-replay/runs";
import { runIsInEvalSet } from "@/lib/views/task-evals/run-to-test";
import { loadTurnView } from "@/lib/views/traces/turn-view";

export const metadata = { title: "Turn" };

type Search = Record<string, string | string[] | undefined>;

type TurnTracePageProps = {
  params: Promise<{ projectId: string; turnId: string }>;
  searchParams: Promise<Search>;
};

type TurnAddress = { projectId: string; turnId: string; search: Search };

/**
 * One turn, call by call: where an Agent health example's "Open in Traces"
 * lands. `?focus=<event id>` rings the call the example is about; the link's
 * hash scrolls to it. Owned (ADR-0004): the project comes from the console
 * scope, Agent health is always on in this edition, so there is no gate. "Save as eval case" follows
 * `evals`.
 *
 * Synchronous: the page draws its header (the eyebrow at once; the title, the turn's numbers, its
 * session and the navigation each in a small Suspense), then the calls in their own, so a click
 * shows the header before any read.
 */
export default function TurnTracePage({ params, searchParams }: TurnTracePageProps) {
  const address = Promise.all([params, searchParams]).then(
    ([{ projectId, turnId }, search]): TurnAddress => ({ projectId, turnId, search }),
  );
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <TurnHeader
        title={
          <Suspense fallback={<TextPlaceholder className="w-72" />}>
            {address.then((turn) => (
              <TurnTitle {...turn} />
            ))}
          </Suspense>
        }
        summary={
          <Suspense fallback={<TextPlaceholder className="w-56" />}>
            {address.then((turn) => (
              <TurnNumbers {...turn} />
            ))}
          </Suspense>
        }
        session={
          <Suspense fallback={<TextPlaceholder className="w-40" />}>
            {address.then((turn) => (
              <TurnSession {...turn} />
            ))}
          </Suspense>
        }
        nav={
          <Suspense fallback={<TurnNavLinks actions={<Skeleton className="h-7 w-28" />} />}>
            {address.then((turn) => (
              <TurnNav {...turn} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<TurnSkeleton />}>
        {address.then((turn) => (
          <TurnBody {...turn} />
        ))}
      </Suspense>
    </div>
  );
}

function focusOf(search: Search): string | null {
  return (Array.isArray(search.focus) ? search.focus[0] : search.focus)?.trim() || null;
}

/**
 * The turn, once per request (React `cache`): the header's parts and the body each ask here. Null
 * without a database; not found for a turn the project does not have.
 */
const readTurn = cache(async (projectId: string, turnId: string, focus: string | null) => {
  if (!(await dbConfigured())) return null;
  const { project, organization } = await requireProjectScope(projectId);
  const view = await loadTurnView(project.id, turnId, organization, focus);
  if (!view) notFound();
  return { projectId: project.id, view };
});

function read({ projectId, turnId, search }: TurnAddress) {
  return readTurn(projectId, turnId, focusOf(search));
}

async function TurnTitle(turn: TurnAddress) {
  const loaded = await read(turn);
  return loaded ? turnTitle(loaded.view.turn) : "Turn";
}

async function TurnNumbers(turn: TurnAddress) {
  const loaded = await read(turn);
  return loaded ? <TurnSummary turn={loaded.view.turn} /> : null;
}

async function TurnSession(turn: TurnAddress) {
  return (await read(turn))?.view.turn.sessionId ?? null;
}

async function TurnNav(turn: TurnAddress) {
  const loaded = await read(turn);
  if (!loaded) return <TurnNavLinks projectId={turn.projectId} />;
  return (
    <TurnNavLinks
      projectId={loaded.projectId}
      sessionHref={loaded.view.sessionHref}
      actions={
        <TurnActions projectId={loaded.projectId} turnId={turn.turnId} search={turn.search} />
      }
    />
  );
}

/** Run to test, and Save as eval case where evals are on and the content may be kept. */
async function TurnActions({ projectId, turnId, search }: TurnAddress) {
  const testAction = await withStatementTimeout(
    async (db) => {
      const [record] = await db
        .select({ taskId: traceTurns.workflowId })
        .from(traceTurns)
        .where(
          and(
            eq(traceTurns.projectId, projectId),
            eq(traceTurns.id, turnId),
            eq(traceTurns.status, "closed"),
          ),
        )
        .limit(1);
      return record?.taskId ? (
        <RunToTest
          projectId={projectId}
          taskId={record.taskId}
          turnId={turnId}
          inEvalSet={await runIsInEvalSet(projectId, record.taskId, turnId, db)}
        />
      ) : null;
    },
    { operation: "trace_turn_test" },
  );
  const pageTask = Array.isArray(search.task) ? search.task[0] : search.task;
  const canSave =
    (await evalsEnabledForProject(projectId)) &&
    !(await isRestrictedBySupportSession()) &&
    (await contentOptIn(projectId));
  return (
    <>
      {testAction}
      {canSave ? (
        <SaveAsEvalCase projectId={projectId} source={{ turnId }} pageTaskId={pageTask ?? null} />
      ) : null}
    </>
  );
}

async function TurnBody(turn: TurnAddress) {
  const loaded = await read(turn);
  if (!loaded) {
    return (
      <p className="rounded-lg border border-accent-mark/40 bg-accent-mark/10 p-3 font-mono text-xs text-cream-dim">
        No database connected yet. Traces become available once setup finishes.
      </p>
    );
  }
  const { projectId, view } = loaded;
  return (
    <TurnDetailView
      bodyOnly
      projectId={projectId}
      turn={view.turn}
      focusEventId={focusOf(turn.search)}
      sessionHref={view.sessionHref}
      conversation={view.conversation}
      hallucinations={view.hallucinations}
      afterSearch={view.afterSearch}
      taskOutcome={view.taskOutcome}
    />
  );
}
