import { and, desc, eq, gt, inArray, isNotNull, isNull, max, sql } from "drizzle-orm";
import { promptVersions } from "@/lib/catalog/agent-config/schema";
import { candidateTexts, type HarnessDb } from "./queries";
import { dropHardCases, saveHardCases } from "./rounds";
import {
  type HarnessCandidateRow,
  type HarnessLiveTextRow,
  type HarnessRunRow,
  harnessCandidates,
  harnessLiveTexts,
  harnessShipments,
} from "./schema";
import type { CandidateKind } from "./types";

/** When each text of Harness went live in the agent, and when it ended (ADR-0039, decision 20). */

type Scope = { projectId: string; kind: CandidateKind; promptId: string | null };

/** The project has one playbook, and each Catalog prompt is a part of its own. */
export function liveScope(
  { projectId, promptId }: Pick<HarnessRunRow, "projectId" | "promptId">,
  kind: CandidateKind,
): Scope {
  return { projectId, kind, promptId: kind === "prompt" ? promptId : null };
}

function openIn({ projectId, kind, promptId }: Scope) {
  return and(
    eq(harnessLiveTexts.projectId, projectId),
    eq(harnessLiveTexts.kind, kind),
    promptId === null ? isNull(harnessLiveTexts.promptId) : eq(harnessLiveTexts.promptId, promptId),
    isNull(harnessLiveTexts.endedAt),
  );
}

/** The text of the part that is live now. Null: the live one is not from Harness, or nobody knows. */
export async function openLiveText(
  scope: Scope,
  db: HarnessDb,
): Promise<HarnessLiveTextRow | null> {
  const [row] = await db.select().from(harnessLiveTexts).where(openIn(scope));
  return row ?? null;
}

type NewLiveText = Pick<HarnessLiveTextRow, "how" | "liveAt" | "liveBy"> &
  Partial<Pick<HarnessLiveTextRow, "match" | "version" | "editedText">>;

/** Keeps that a candidate went live. The text that was live until then ends, and its test cases guard it. */
export async function wentLive(
  run: HarnessRunRow,
  candidate: Pick<HarnessCandidateRow, "id" | "kind">,
  live: NewLiveText,
  db: HarnessDb,
): Promise<HarnessLiveTextRow> {
  const { kind } = candidate;
  const scope = liveScope(run, kind);
  await db
    .update(harnessLiveTexts)
    .set({ endedAt: live.liveAt, endedHow: "replaced" })
    .where(openIn(scope));
  // A copy changes no version of the Catalog.
  const version =
    live.version ?? (kind === "playbook" ? await nextPlaybook(run.projectId, db) : run.baseVersion);
  const [row] = await db
    .insert(harnessLiveTexts)
    .values({ ...scope, candidateId: candidate.id, runId: run.id, ...live, version })
    .returning();
  if (!row) throw new Error("the harness live text row is missing");
  await saveHardCases(run, candidate, version ?? 0, db);
  return row;
}

/**
 * The prompt that a person copied into the agent and that is live there. Null: the live prompt is the
 * one of the Catalog, or the one that the traces have.
 */
export async function copiedPromptOf(
  projectId: string,
  /** The live Catalog prompt. A version that is newer than the copy is a later change of a person. */
  prompt: { id: string; version: number } | null,
  db: HarnessDb,
): Promise<{ row: HarnessLiveTextRow; text: string } | null> {
  const scope = { projectId, kind: "prompt" as const, promptId: prompt?.id ?? null };
  const row = await openLiveText(scope, db);
  if (!row || row.how === "shipped" || (prompt && prompt.version !== row.version)) return null;
  if (row.editedText) return { row, text: row.editedText };
  const candidates = await db
    .select()
    .from(harnessCandidates)
    .where(eq(harnessCandidates.id, row.candidateId));
  const text = (await candidateTexts(candidates, db)).get(row.candidateId);
  return text ? { row, text } : null;
}

export async function endLiveText(
  { id, projectId, kind, promptId }: HarnessLiveTextRow,
  endedAt: Date,
  endedHow: NonNullable<HarnessLiveTextRow["endedHow"]>,
  db: HarnessDb,
): Promise<void> {
  await db
    .update(harnessLiveTexts)
    .set({ endedAt, endedHow })
    .where(and(eq(harnessLiveTexts.id, id), isNull(harnessLiveTexts.endedAt)));
  // The cases guard a text that is not live any more. A taken-back text gives new ones.
  if (endedHow === "gone") await dropHardCases({ projectId, kind, promptId }, db);
}

/** The number of the next playbook of the project, shipped or copied. */
export async function nextPlaybook(projectId: string, db: HarnessDb): Promise<number> {
  const [copied] = await db
    .select({ version: max(harnessLiveTexts.version) })
    .from(harnessLiveTexts)
    .where(and(eq(harnessLiveTexts.projectId, projectId), eq(harnessLiveTexts.kind, "playbook")));
  const [shipped] = await db
    .select({ version: max(harnessShipments.version) })
    .from(harnessShipments)
    .where(and(eq(harnessShipments.projectId, projectId), eq(harnessShipments.kind, "playbook")));
  return Math.max(copied?.version ?? 0, shipped?.version ?? 0) + 1;
}

/**
 * When the live prompt or playbook last changed: a text of Harness that went live or was taken back, or a
 * new text of a Catalog prompt. A prompt that a person only adds to the Catalog changes no agent. Null:
 * no change is known.
 */
export async function lastLiveChange(projectId: string, db: HarnessDb): Promise<Date | null> {
  const { promptId, version, publishedAt, text } = promptVersions;
  const versions = db
    .select({
      text,
      publishedAt,
      previous: sql<
        string | null
      >`lag(${text}) over (partition by ${promptId} order by ${version})`.as("previous"),
    })
    .from(promptVersions)
    .where(and(eq(promptVersions.projectId, projectId), isNotNull(publishedAt)))
    .as("versions");
  const [[harness], [catalog]] = await Promise.all([
    db
      .select({ live: max(harnessLiveTexts.liveAt), ended: max(harnessLiveTexts.endedAt) })
      .from(harnessLiveTexts)
      .where(eq(harnessLiveTexts.projectId, projectId)),
    db
      .select({ at: max(versions.publishedAt) })
      .from(versions)
      .where(sql`${versions.previous} <> ${versions.text}`),
  ]);
  const times = [harness?.live, harness?.ended, catalog?.at].flatMap((at) => at?.getTime() ?? []);
  return times.length > 0 ? new Date(Math.max(...times)) : null;
}

/** Every time that these candidates were live, the newest first. */
export async function liveTextsOf(
  candidateIds: readonly string[],
  db: HarnessDb,
): Promise<HarnessLiveTextRow[]> {
  if (candidateIds.length === 0) return [];
  return db
    .select()
    .from(harnessLiveTexts)
    .where(inArray(harnessLiveTexts.candidateId, [...candidateIds]))
    .orderBy(desc(harnessLiveTexts.liveAt), desc(harnessLiveTexts.id));
}

/** The texts of the project that went live after `since`, the newest first. */
export async function listLiveTexts(
  projectId: string,
  since: Date,
  db: HarnessDb,
): Promise<HarnessLiveTextRow[]> {
  return db
    .select()
    .from(harnessLiveTexts)
    .where(and(eq(harnessLiveTexts.projectId, projectId), gt(harnessLiveTexts.liveAt, since)))
    .orderBy(desc(harnessLiveTexts.liveAt), desc(harnessLiveTexts.id));
}
