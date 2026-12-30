import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { prompts } from "@/lib/catalog/agent-config/schema";
import type { ProjectNotice } from "@/lib/views/alerts/notices";
import { recentTurns } from "./cases";
import { type CopyMatch, playbookCopy, promptCopy } from "./copied";
import { endLiveText, liveScope, openLiveText, wentLive } from "./live-texts";
import { harnessPartHref } from "./paths";
import { fmtPercent } from "./percent";
import { armResultsOf, candidateTexts, type HarnessDb } from "./queries";
import {
  type HarnessCandidateRow,
  type HarnessLiveTextRow,
  type HarnessRunRow,
  harnessCandidates,
  harnessLiveTexts,
  harnessRuns,
  harnessShipments,
} from "./schema";
import { lockShipments } from "./ship";
import {
  GONE_HOURS,
  GONE_TASKS,
  LOOK_DAYS,
  LOOK_EVERY_MINUTES,
  LOOK_TASKS,
  LOOK_TEXTS,
  SEEN_TASKS,
} from "./thresholds";
import { type LiveTrack, loadLiveTrack, type TrackDeps, WINDOW_MS } from "./track";
import type { CandidateKind } from "./types";

/**
 * Sees when a text of Harness is live, and whether it helps (ADR-0039, decision 20). Most people copy
 * the text into their own code, so Ratel looks for it in the system prompts of new traces. It calls no
 * model, and it only keeps what it saw: a person decides what to do.
 */

const DAY_MS = 86_400_000;

export type SightDeps = TrackDeps & {
  /** Whether the project lets Ratel read captured text. */
  readContent: (projectId: string) => Promise<boolean>;
  /** The system prompt that each task recorded, and when it started. Null: it recorded none. */
  systems: (
    projectId: string,
    turnIds: readonly string[],
  ) => Promise<Map<string, { startedAt: Date; system: string | null }>>;
  tell: (notice: ProjectNotice) => Promise<void>;
};

export type SightResult = { seen: number; gone: number; compared: number };

type Learned = { candidate: HarnessCandidateRow; run: HarnessRunRow };

/** The candidates that a look can say something about: new ones, and the ones that are live. */
function watched(now: Date) {
  return and(
    eq(harnessRuns.kind, "training"),
    eq(harnessRuns.status, "completed"),
    or(
      gt(harnessRuns.finishedAt, new Date(now.getTime() - LOOK_DAYS * DAY_MS)),
      inArray(
        harnessCandidates.id,
        sql`(select candidate_id from harness_live_texts where ended_at is null or compared_at is null)`,
      ),
    ),
  );
}

function due(now: Date) {
  const before = new Date(now.getTime() - LOOK_EVERY_MINUTES * 60_000);
  return or(isNull(harnessCandidates.lookedAt), lt(harnessCandidates.lookedAt, before));
}

/** The projects with a text to look for. It does not need a part that is on: a look costs no money. */
export async function projectsToLookAt(now: Date, limit: number, db: HarnessDb): Promise<string[]> {
  const rows = await db
    .select({ projectId: harnessCandidates.projectId })
    .from(harnessCandidates)
    .innerJoin(harnessRuns, eq(harnessRuns.id, harnessCandidates.runId))
    .where(and(watched(now), due(now)))
    .groupBy(harnessCandidates.projectId)
    .orderBy(sql`min(${harnessCandidates.lookedAt}) nulls first`)
    .limit(limit);
  return rows.map(({ projectId }) => projectId);
}

export async function lookAtLiveTexts(projectId: string, deps: SightDeps): Promise<SightResult> {
  const { db } = deps;
  const now = deps.now();
  const learned: Learned[] = await db
    .select({ candidate: harnessCandidates, run: harnessRuns })
    .from(harnessCandidates)
    .innerJoin(harnessRuns, eq(harnessRuns.id, harnessCandidates.runId))
    .where(and(eq(harnessCandidates.projectId, projectId), watched(now)))
    .orderBy(desc(harnessRuns.createdAt), desc(harnessCandidates.id));
  const ids = learned.map(({ candidate }) => candidate.id);
  if (ids.length === 0) return { seen: 0, gone: 0, compared: 0 };
  const claimed = await db
    .update(harnessCandidates)
    .set({ lookedAt: now })
    .where(and(inArray(harnessCandidates.id, ids), due(now)))
    .returning({ id: harnessCandidates.id });
  if (claimed.length === 0) return { seen: 0, gone: 0, compared: 0 };
  await endReplacedPrompts(projectId, now, db);
  const found = await lookForCopies(projectId, learned, now, deps);
  return { ...found, compared: await compareLiveTexts(projectId, now, deps) };
}

/** A shipped prompt is live until the Catalog has a newer version, from any person. */
async function endReplacedPrompts(projectId: string, now: Date, db: HarnessDb): Promise<void> {
  const rows = await db
    .select({ live: harnessLiveTexts })
    .from(harnessLiveTexts)
    .innerJoin(prompts, eq(prompts.id, harnessLiveTexts.promptId))
    .where(
      and(
        eq(harnessLiveTexts.projectId, projectId),
        eq(harnessLiveTexts.how, "shipped"),
        isNull(harnessLiveTexts.endedAt),
        ne(harnessLiveTexts.version, prompts.version),
      ),
    );
  for (const { live } of rows) await endLiveText(live, now, "replaced", db);
}

/** A task with the system prompt that its trace recorded. */
type Task = { startedAt: Date; endedAt: Date; system: string };
type Found = Task & { match: CopyMatch };

async function lookForCopies(
  projectId: string,
  learned: readonly Learned[],
  now: Date,
  deps: SightDeps,
): Promise<{ seen: number; gone: number }> {
  const none = { seen: 0, gone: 0 };
  const { db } = deps;
  const shipped = await db
    .select({ candidateId: harnessShipments.candidateId })
    .from(harnessShipments)
    .where(eq(harnessShipments.projectId, projectId));
  // The text that Ratel shipped is live by its version, and stays in the traces for a time after it ended.
  const isShipped = new Set(shipped.map(({ candidateId }) => candidateId));
  const groups = new Map<string, Learned[]>();
  for (const one of learned) {
    if (isShipped.has(one.candidate.id)) continue;
    const { kind, promptId } = liveScope(one.run, one.candidate.kind);
    const key = `${kind}:${promptId}`;
    groups.set(key, [...(groups.get(key) ?? []), one]);
  }
  if (groups.size === 0 || !(await deps.readContent(projectId))) return none;
  const wanted = new Map<string, { open: HarnessLiveTextRow | null; all: Learned[] }>();
  for (const [key, all] of groups) {
    const [first] = all;
    if (!first) continue;
    const open = await openLiveText(liveScope(first.run, first.candidate.kind), db);
    wanted.set(key, {
      open,
      all: all.filter(({ candidate }, i) => i < LOOK_TEXTS || candidate.id === open?.candidateId),
    });
  }
  const cursors = [...wanted.values()].flatMap(({ all }) => all.map(cursorOf));
  const tasks = await tasksSince(new Date(Math.min(...cursors.map(Number))), projectId, deps);
  if (tasks.length === 0) return none;
  const texts = await candidateTexts(
    learned.map(({ candidate }) => candidate),
    db,
  );
  const total = { ...none };
  for (const { open, all } of wanted.values()) {
    const { seen, gone } = await lookInScope(open, all, tasks, texts, now, db);
    total.seen += seen;
    total.gone += gone;
  }
  return total;
}

function cursorOf({ candidate, run }: Learned): Date {
  return candidate.lookedUntil ?? run.finishedAt ?? run.createdAt;
}

/** The newest tasks with a recorded system prompt, the oldest first. */
async function tasksSince(
  since: Date,
  projectId: string,
  { db, systems }: SightDeps,
): Promise<Task[]> {
  const turns = await recentTurns(projectId, db, LOOK_TASKS, since);
  const recorded = await systems(
    projectId,
    turns.map(({ id }) => id),
  );
  return turns
    .flatMap(({ id, endedAt }): Task[] => {
      const one = recorded.get(id);
      return one?.system?.trim() && endedAt
        ? [{ startedAt: one.startedAt, endedAt, system: one.system }]
        : [];
    })
    .toSorted((a, b) => a.endedAt.getTime() - b.endedAt.getTime());
}

/** What the tasks say about one part: the open copy is still there, another one is live, or none is. */
async function lookInScope(
  open: HarnessLiveTextRow | null,
  all: readonly Learned[],
  tasks: readonly Task[],
  texts: ReadonlyMap<string, string>,
  now: Date,
  db: HarnessDb,
): Promise<{ seen: number; gone: number }> {
  const newest = tasks.at(-1)?.endedAt;
  if (!newest) return { seen: 0, gone: 0 };
  const matched = all.map((one) => ({ ...one, found: copiesIn(one, tasks, texts) }));
  // A later text often has the whole earlier one in it: a task belongs to the text that fits best.
  const fitOf = ({ candidate }: Learned, { match: { match } }: Found) =>
    (match === "exact" ? 1e9 : 0) + lengthOf(candidate, texts);
  const best = new Map<number, number>();
  for (const one of matched) {
    for (const task of one.found) {
      best.set(+task.endedAt, Math.max(best.get(+task.endedAt) ?? 0, fitOf(one, task)));
    }
  }
  const read = matched.map((one) => ({
    ...one,
    found: one.found.filter((task) => fitOf(one, task) === best.get(+task.endedAt)),
  }));
  const live = open && read.find(({ candidate }) => candidate.id === open.candidateId);
  const lastSeen = live?.found.at(-1);
  if (open && lastSeen && open.match === null) {
    // A person marked it, and the traces have it too.
    await db
      .update(harnessLiveTexts)
      .set({ match: lastSeen.match.match, editedText: editedOf(open.kind, lastSeen) })
      .where(eq(harnessLiveTexts.id, open.id));
  }
  // Two texts can be live at the same time while a new one rolls out: the one that stays wins.
  const after = Math.max(lastSeen?.endedAt.getTime() ?? 0, open?.liveAt.getTime() ?? 0);
  const next = read
    .filter(({ candidate }) => candidate.id !== open?.candidateId)
    .map((one) => ({ ...one, found: one.found.filter(({ endedAt }) => endedAt.getTime() > after) }))
    .filter(({ found }) => found.length >= SEEN_TASKS)
    .toSorted((a, b) => Number(b.found.at(-1)?.endedAt) - Number(a.found.at(-1)?.endedAt))[0];
  const [first] = next?.found ?? [];
  const last = next?.found.at(-1);
  let gone = 0;
  if (next && first && last) {
    await db.transaction(async (transaction) => {
      const tx = transaction as unknown as HarnessDb;
      await lockShipments(next.run.projectId, tx);
      await wentLive(
        next.run,
        next.candidate,
        {
          how: "seen",
          match: last.match.match,
          editedText: editedOf(next.candidate.kind, last),
          liveAt: first.startedAt,
          liveBy: null,
        },
        tx,
      );
    });
  } else if (open && live && open.match !== null && !lastSeen) {
    // The match says that the traces had it: they do not any more.
    const since = cursorOf(live);
    const without = tasks.filter(({ endedAt }) => endedAt > since).length;
    const isLong = now.getTime() - since.getTime() >= GONE_HOURS * 3_600_000;
    if (without >= GONE_TASKS && isLong) {
      await endLiveText(open, since, "gone", db);
      gone = 1;
    }
  }
  const liveId = next?.candidate.id ?? (gone ? null : open?.candidateId);
  for (const { candidate, found } of read) {
    const until =
      candidate.id === liveId
        ? found.at(-1)?.endedAt
        : // Too few tasks have it: the next look counts them again.
          found.length > 0 && found.length < SEEN_TASKS && !open
          ? new Date((found[0]?.endedAt.getTime() ?? 0) - 1)
          : newest;
    if (!until) continue;
    await db
      .update(harnessCandidates)
      .set({ lookedUntil: until })
      .where(eq(harnessCandidates.id, candidate.id));
  }
  return { seen: next ? 1 : 0, gone };
}

function copiesIn(
  one: Learned,
  tasks: readonly Task[],
  texts: ReadonlyMap<string, string>,
): Found[] {
  const { candidate, run } = one;
  const text = texts.get(candidate.id);
  const known = new Map<string, CopyMatch | null>();
  const matchOf = (system: string): CopyMatch | null => {
    if (candidate.kind === "prompt") {
      return text ? promptCopy(system, { text, before: run.baseText }) : null;
    }
    const { playbook } = candidate;
    return playbook ? playbookCopy(system, { playbook, before: run.basePlaybook }) : null;
  };
  const since = cursorOf(one);
  return tasks.flatMap((task) => {
    if (task.endedAt <= since) return [];
    const match = known.has(task.system) ? known.get(task.system) : matchOf(task.system);
    known.set(task.system, match ?? null);
    return match ? [{ ...task, match }] : [];
  });
}

function lengthOf({ id, playbook }: HarnessCandidateRow, texts: ReadonlyMap<string, string>) {
  return playbook
    ? playbook.items.reduce((sum, { text }) => sum + text.length, 0)
    : (texts.get(id)?.length ?? 0);
}

function editedOf(kind: CandidateKind, { match }: Found): string | null {
  return kind === "prompt" && match.match === "close" ? match.text : null;
}

/** Keeps the live quality after each text that went live, until its 7 days are over. Tells a worse one. */
async function compareLiveTexts(projectId: string, now: Date, deps: SightDeps): Promise<number> {
  const { db } = deps;
  const rows = await db
    .select({ live: harnessLiveTexts, run: harnessRuns })
    .from(harnessLiveTexts)
    .innerJoin(harnessRuns, eq(harnessRuns.id, harnessLiveTexts.runId))
    .where(and(eq(harnessLiveTexts.projectId, projectId), isNull(harnessLiveTexts.comparedAt)));
  let compared = 0;
  for (const { live, run } of rows) {
    const earlier = await db
      .select()
      .from(harnessLiveTexts)
      .where(
        and(
          eq(harnessLiveTexts.candidateId, live.candidateId),
          lt(harnessLiveTexts.liveAt, live.liveAt),
          isNotNull(harnessLiveTexts.endedAt),
        ),
      );
    const track = await loadLiveTrack(
      run,
      [...earlier, live],
      await armResultsOf(run.id, db),
      deps,
    );
    if (!track || track === "unavailable") continue;
    const isOver = live.endedAt !== null || now.getTime() - live.liveAt.getTime() >= WINDOW_MS;
    await db
      .update(harnessLiveTexts)
      .set({
        verdict: track.verdict,
        sides: track.measured && { ...track.measured, scorers: track.scorers },
        comparedAt: isOver ? now : null,
      })
      .where(eq(harnessLiveTexts.id, live.id));
    compared += 1;
    if (track.verdict === "worse" && !live.endedAt) await deps.tell(worseNotice(live, track));
  }
  return compared;
}

function worseNotice(
  { id, projectId, kind, how }: HarnessLiveTextRow,
  { measured }: LiveTrack,
): ProjectNotice {
  const rates = measured
    ? ` ${fmtPercent(measured.after.passRate ?? 0)} of the tasks pass, and ${fmtPercent(measured.before.passRate ?? 0)} passed before.`
    : "";
  const back =
    how === "shipped"
      ? "You can put the version before back with one click."
      : "The page has the text from before to copy back.";
  return {
    projectId,
    key: `harness-worse:${id}`,
    title: `Live quality is worse with the new ${kind}`,
    text: `The new ${kind} is live.${rates} ${back} Ratel changes nothing by itself.`,
    path: harnessPartHref(projectId, kind),
  };
}
