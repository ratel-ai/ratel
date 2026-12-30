import { and, desc, eq, isNotNull } from "drizzle-orm";
import { publishPromptVersion } from "@/lib/catalog/agent-config/queries";
import { endLiveText, liveScope, liveTextsOf, openLiveText, wentLive } from "./live-texts";
import { getHarnessRun, type HarnessDb, promptOf } from "./queries";
import { saveHardCases } from "./rounds";
import {
  type HarnessCandidateRow,
  type HarnessLiveTextRow,
  type HarnessRunRow,
  harnessCandidates,
  harnessLiveTexts,
  harnessShipments,
} from "./schema";
import {
  lockShipments,
  refuse,
  type ShipDeps,
  type ShipResult,
  shipPlaybook,
  shippedLive,
} from "./ship";

/**
 * What a person says about a text of Harness that is live: "I put it live", for traces that hold no
 * system prompt, and "put the version before back". A shipped text goes back with this one act, always
 * as a new version. Ratel cannot change a copied one: the person puts the old text back, and says so.
 */

type Input = { projectId: string; candidateId: string; actor: string };
type Refused = Extract<ShipResult, { ok: false }>;

export type MarkLiveResult = { ok: true; live: HarnessLiveTextRow; already: boolean } | Refused;

export function markLive(input: Input, deps: ShipDeps): Promise<MarkLiveResult> {
  return change(input, deps, async ({ candidate, run }, tx): Promise<MarkLiveResult> => {
    if (run.status !== "completed") {
      return refuse("not_finished", "The run did not finish, so there is no text to put live.");
    }
    const [newest] = await liveTextsOf([candidate.id], tx);
    if (newest && !newest.endedAt) return { ok: true, live: newest, already: true };
    const live = { how: "marked" as const, liveAt: deps.now(), liveBy: input.actor };
    return { ok: true, live: await wentLive(run, candidate, live, tx), already: false };
  });
}

/**
 * `version`: the new version that has the text from before. Null: no text is in the place of this one,
 * or the person put it back in their own code.
 */
export type TakeBackResult =
  | { ok: true; live: HarnessLiveTextRow; version: number | null }
  | Refused;

export function takeBack(input: Input, deps: ShipDeps): Promise<TakeBackResult> {
  return change(input, deps, async ({ candidate, run }, tx): Promise<TakeBackResult> => {
    const live = await openLiveText(liveScope(run, candidate.kind), tx);
    if (live?.candidateId !== candidate.id) {
      return refuse("not_live", "This text is not the live one. Nothing was changed.");
    }
    const now = deps.now();
    let version: number | null = null;
    if (live.how === "shipped") {
      const back =
        candidate.kind === "prompt"
          ? await publishBefore(run, live, input.actor, tx)
          : await shipBefore(live, input.actor, now, tx);
      if (!back.ok) return back;
      version = back.version;
    }
    await endLiveText(live, now, "taken_back", tx);
    // A copied prompt changes no version of the Catalog.
    const before = candidate.kind === "prompt" ? (version ?? run.baseVersion) : version;
    await saveHardCases(run, candidate, before ?? 0, tx, "taken_back");
    return { ok: true, live: { ...live, endedAt: now, endedHow: "taken_back" }, version };
  });
}

async function change<T>(
  { projectId, candidateId }: Input,
  deps: ShipDeps,
  act: (
    learned: { candidate: HarnessCandidateRow; run: HarnessRunRow },
    tx: HarnessDb,
  ) => Promise<T | Refused>,
): Promise<T | Refused> {
  if (!(await deps.enabled(projectId))) {
    return refuse("off", "Harness is not on for this project.");
  }
  return deps.db.transaction(async (transaction): Promise<T | Refused> => {
    const tx = transaction as unknown as HarnessDb;
    await lockShipments(projectId, tx);
    const [candidate] = await tx
      .select()
      .from(harnessCandidates)
      .where(
        and(eq(harnessCandidates.projectId, projectId), eq(harnessCandidates.id, candidateId)),
      );
    const run = candidate && (await getHarnessRun(projectId, candidate.runId, tx));
    if (!run) return refuse("not_found", "This candidate does not exist.");
    return act({ candidate, run }, tx);
  });
}

type Back = { ok: true; version: number | null } | Refused;

/** The version that the run started from, as a new version: the history keeps both. */
async function publishBefore(
  run: HarnessRunRow,
  live: HarnessLiveTextRow,
  actor: string,
  tx: HarnessDb,
): Promise<Back> {
  const prompt = promptOf(run);
  if (!prompt || live.version === null) return refuse("not_live", "This prompt is not live.");
  const published = await publishPromptVersion(
    run.projectId,
    prompt.id,
    { version: prompt.baseVersion, expectedVersion: live.version, actor },
    tx,
  );
  return published.ok
    ? { ok: true, version: published.row.version }
    : refuse("stale", "The live prompt changed after this one. Nothing was changed.");
}

/** The playbook that this one took the place of. With none before it, the agent gets no playbook. */
async function shipBefore(
  live: HarnessLiveTextRow,
  actor: string,
  now: Date,
  tx: HarnessDb,
): Promise<Back> {
  const { projectId } = live;
  const ofProject = and(
    eq(harnessShipments.projectId, projectId),
    eq(harnessShipments.kind, "playbook"),
  );
  const before = await playbookBefore(live, tx);
  const [candidate] = before
    ? await tx.select().from(harnessCandidates).where(eq(harnessCandidates.id, before.candidateId))
    : [];
  const run = candidate && (await getHarnessRun(projectId, candidate.runId, tx));
  if (!run) {
    await tx
      .update(harnessShipments)
      .set({ endedAt: now })
      .where(and(ofProject, eq(harnessShipments.version, live.version ?? 0)));
    return { ok: true, version: null };
  }
  const values = { projectId, candidateId: candidate.id, kind: candidate.kind };
  const shipped = await shipPlaybook({ ...values, shippedBy: actor, shippedAt: now }, tx);
  if (!shipped.ok) return shipped;
  // The one that goes back ends first: a part has one live text.
  await endLiveText(live, now, "taken_back", tx);
  await shippedLive(run, candidate, shipped.shipment, tx);
  return { ok: true, version: shipped.shipment.version };
}

/** The shipped playbook that gave its place to this one. One that a person took back does not come again. */
async function playbookBefore(
  live: HarnessLiveTextRow,
  tx: HarnessDb,
): Promise<HarnessLiveTextRow | null> {
  const ended = await tx
    .select()
    .from(harnessLiveTexts)
    .where(
      and(
        eq(harnessLiveTexts.projectId, live.projectId),
        eq(harnessLiveTexts.kind, "playbook"),
        isNotNull(harnessLiveTexts.endedAt),
      ),
    )
    .orderBy(desc(harnessLiveTexts.liveAt));
  let one: HarnessLiveTextRow | undefined = live;
  for (const row of ended) {
    if (row.endedAt?.getTime() !== one.liveAt.getTime()) continue;
    one = row;
    const isOther = row.candidateId !== live.candidateId && row.how === "shipped";
    if (isOther && row.endedHow === "replaced") return row;
  }
  return null;
}
