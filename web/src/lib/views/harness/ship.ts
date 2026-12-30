import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { LivePlaybook } from "@/lib/catalog/agent-config/pull-route-handler";
import { publishPromptVersion } from "@/lib/catalog/agent-config/queries";
import { prompts } from "@/lib/catalog/agent-config/schema";
import { getDb } from "@/lib/platform/db/client";
import { harnessOffForAll } from "./gate";
import { playbookSection } from "./playbook";
import { getHarnessRun, type HarnessDb, livePlaybookOf, promptOf } from "./queries";
import { saveHardCases } from "./rounds";
import {
  type HarnessCandidateRow,
  type HarnessRunRow,
  type HarnessShipmentRow,
  harnessCandidates,
  harnessShipments,
} from "./schema";
import type { CandidateKind } from "./types";

/**
 * "Approve and ship" of a candidate (ADR-0039): one act of a person, the same from the page and over
 * MCP. It ships only on what the run tested it with: when the other part changed since, its scores are
 * about an agent that is not live any more. A prompt candidate becomes the next live version of its Catalog prompt, through the publish
 * that the proposed prompt edits use, and only on the version that the run improved. A prompt
 * that is not in the Catalog is never published: a person copies it. A playbook becomes the one live playbook of the project, which `GET /v1/agent-config` serves.
 */

export type ShipRefusal =
  | "off"
  | "not_found"
  | "not_in_catalog"
  | "not_finished"
  | "stale"
  | "conflict"
  | "not_live";
export type ShipResult =
  | { ok: true; shipment: HarnessShipmentRow; already: boolean }
  | { ok: false; code: ShipRefusal; message: string };
export type WithdrawResult =
  | { ok: true; shipment: HarnessShipmentRow }
  | Extract<ShipResult, { ok: false }>;

export type ShipDeps = {
  db: HarnessDb;
  enabled: (projectId: string) => Promise<boolean>;
  now: () => Date;
};

const NEW_RUN = "Start a new run on what is live now.";
/** Why the scores of a candidate are not about the live agent, by the part that changed. */
const CHANGED: Record<CandidateKind, string> = {
  prompt: `The live prompt changed after this run started, so the scores are not about it. ${NEW_RUN}`,
  playbook: `The live playbook changed after this run started, so the scores are not about it. ${NEW_RUN}`,
};

const NOT_IN_CATALOG =
  "This prompt is not in the Catalog, so Ratel cannot publish it. Copy the text into your agent, or add the prompt to the Catalog.";

export async function shipHarnessCandidate(
  input: { projectId: string; candidateId: string; actor: string },
  deps: ShipDeps,
): Promise<ShipResult> {
  if (!(await deps.enabled(input.projectId))) {
    return refuse("off", "Harness is not on for this project.");
  }
  return deps.db.transaction(async (transaction): Promise<ShipResult> => {
    const tx = transaction as unknown as HarnessDb;
    await lockShipments(input.projectId, tx);
    const [candidate] = await tx
      .select()
      .from(harnessCandidates)
      .where(
        and(
          eq(harnessCandidates.projectId, input.projectId),
          eq(harnessCandidates.id, input.candidateId),
        ),
      );
    const run = candidate && (await getHarnessRun(input.projectId, candidate.runId, tx));
    if (!run) return refuse("not_found", "This candidate does not exist.");
    if (run.status !== "completed") {
      return refuse("not_finished", "The run did not finish, so the candidate has no full score.");
    }
    const [last] = await shipmentsOf([candidate.id], tx);
    const isLive = last && (candidate.kind === "prompt" || !last.endedAt);
    if (isLive) return { ok: true, shipment: last, already: true };
    if (candidate.kind === "prompt" && !promptOf(run)) {
      return refuse("not_in_catalog", NOT_IN_CATALOG);
    }
    const changed = changedSince(run, candidate.kind, await liveVersionsOf(run, tx));
    if (changed) return refuse("stale", `${CHANGED[changed]} Nothing was shipped.`);
    const values = {
      projectId: input.projectId,
      candidateId: candidate.id,
      kind: candidate.kind,
      shippedBy: input.actor,
      shippedAt: deps.now(),
    };
    const shipped =
      candidate.kind === "playbook"
        ? await shipPlaybook(values, tx)
        : await shipPrompt(run, candidate, values, tx);
    if (shipped.ok) await saveHardCases(run, candidate, shipped.shipment.version, tx);
    return shipped;
  });
}

/**
 * Takes the live playbook back, with nothing in its place. The caller names the candidate, so a page
 * that is out of date never withdraws a newer playbook. The shipment stays, with the time it ended.
 */
export async function withdrawPlaybook(
  input: { projectId: string; candidateId: string },
  deps: ShipDeps,
): Promise<WithdrawResult> {
  if (!(await deps.enabled(input.projectId))) {
    return refuse("off", "Harness is not on for this project.");
  }
  return deps.db.transaction(async (transaction): Promise<WithdrawResult> => {
    const tx = transaction as unknown as HarnessDb;
    await lockShipments(input.projectId, tx);
    const [shipment] = await tx
      .update(harnessShipments)
      .set({ endedAt: deps.now() })
      .where(
        and(
          eq(harnessShipments.projectId, input.projectId),
          eq(harnessShipments.candidateId, input.candidateId),
          eq(harnessShipments.kind, "playbook"),
          isNull(harnessShipments.endedAt),
        ),
      )
      .returning();
    return shipment
      ? { ok: true, shipment }
      : refuse("not_live", "This is not the live playbook. Nothing was withdrawn.");
  });
}

/** One change of what is live in the project at a time: a second one sees what the first one did. */
async function lockShipments(projectId: string, tx: HarnessDb): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`harness-ship:${projectId}`}, 0))`,
  );
}

type NewShipment = Omit<HarnessShipmentRow, "id" | "version" | "endedAt">;

async function shipPrompt(
  run: HarnessRunRow,
  { promptVersionId }: HarnessCandidateRow,
  values: NewShipment,
  tx: HarnessDb,
): Promise<ShipResult> {
  const prompt = promptOf(run);
  if (!prompt || !promptVersionId) return refuse("not_in_catalog", NOT_IN_CATALOG);
  const published = await publishPromptVersion(
    run.projectId,
    prompt.id,
    {
      candidateId: promptVersionId,
      expectedVersion: prompt.baseVersion,
      actor: values.shippedBy,
    },
    tx,
  );
  if (!published.ok) {
    return published.reason === "name_conflict"
      ? refuse("conflict", "Another live prompt has this name. Nothing was published.")
      : refuse("stale", `${CHANGED.prompt} Nothing was shipped.`);
  }
  return keep({ ...values, version: published.row.version }, tx);
}

async function shipPlaybook(values: NewShipment, tx: HarnessDb): Promise<ShipResult> {
  const ofProject = and(
    eq(harnessShipments.projectId, values.projectId),
    eq(harnessShipments.kind, "playbook"),
  );
  const [newest] = await tx
    .select({ version: harnessShipments.version })
    .from(harnessShipments)
    .where(ofProject)
    .orderBy(desc(harnessShipments.version))
    .limit(1);
  await tx
    .update(harnessShipments)
    .set({ endedAt: values.shippedAt })
    .where(and(ofProject, isNull(harnessShipments.endedAt)));
  return keep({ ...values, version: (newest?.version ?? 0) + 1 }, tx);
}

async function keep(values: NewShipment & { version: number }, tx: HarnessDb): Promise<ShipResult> {
  const [shipment] = await tx.insert(harnessShipments).values(values).returning();
  if (!shipment) throw new Error("the harness shipment row is missing");
  return { ok: true, shipment, already: false };
}

/** Every time that these candidates went live, the newest first. */
async function shipmentsOf(
  candidateIds: readonly string[],
  db: HarnessDb,
): Promise<HarnessShipmentRow[]> {
  if (candidateIds.length === 0) return [];
  return db
    .select()
    .from(harnessShipments)
    .where(inArray(harnessShipments.candidateId, [...candidateIds]))
    .orderBy(desc(harnessShipments.shippedAt), desc(harnessShipments.version));
}

/** Where a candidate is on its way to the agent. */
export type ShipState = {
  /** `closed`: it cannot go live, and `reason` says why. */
  state: "ready" | "live" | "ended" | "closed";
  /** The newest shipment. A playbook that ended can be approved again; a prompt cannot. */
  shipment: HarnessShipmentRow | null;
  /** Every shipment, the newest first. */
  history: HarnessShipmentRow[];
  canShip: boolean;
  reason: string | null;
  /** The part that changed after the run started, so the scores are about an older agent. */
  changed: CandidateKind | null;
};

/** The state of each candidate of a run, by its id. */
export async function shipStatesOf(
  run: HarnessRunRow,
  candidates: readonly HarnessCandidateRow[],
  db: HarnessDb = getDb(),
): Promise<Map<string, ShipState>> {
  const [shipments, live] = await Promise.all([
    shipmentsOf(
      candidates.map(({ id }) => id),
      db,
    ),
    liveVersionsOf(run, db),
  ]);
  return new Map(
    candidates.map(({ id, kind }): [string, ShipState] => {
      const history = shipments.filter(({ candidateId }) => candidateId === id);
      const shipment = history[0] ?? null;
      const changed = changedSince(run, kind, live);
      const state = (
        name: ShipState["state"],
        { canShip = false, reason = null as string | null } = {},
      ): [string, ShipState] => [id, { state: name, shipment, history, canShip, reason, changed }];
      const outdated = changed && { canShip: false, reason: CHANGED[changed] };
      if (shipment) {
        if (kind === "playbook") {
          return shipment.endedAt ? state("ended", outdated ?? { canShip: true }) : state("live");
        }
        return state(shipment.version === live.prompt ? "live" : "ended");
      }
      if (run.status !== "completed") {
        return state("closed", { reason: "You can approve it when the run is done." });
      }
      if (outdated) return state("closed", outdated);
      if (kind === "prompt" && !run.promptId) return state("closed", { reason: NOT_IN_CATALOG });
      return state("ready", { canShip: true });
    }),
  );
}

export type LiveVersions = { prompt: number | null; playbook: number | null };

/** The live version of the run's Catalog prompt, and of the playbook. */
export async function liveVersionsOf(run: HarnessRunRow, db: HarnessDb): Promise<LiveVersions> {
  const [prompt, playbook] = await Promise.all([
    run.promptId
      ? db
          .select({ version: prompts.version })
          .from(prompts)
          .where(and(eq(prompts.projectId, run.projectId), eq(prompts.id, run.promptId)))
      : [],
    livePlaybookOf(run.projectId, db),
  ]);
  return { prompt: prompt[0]?.version ?? null, playbook: playbook?.version ?? null };
}

/**
 * The part that is not as the run tested it. A prompt needs both parts as they were: it is an edit of
 * one version. A playbook takes the place of the live one, so only the prompt counts: its scores say
 * what the agent does with this playbook, whichever one is live until then. Null: nothing changed.
 */
function changedSince(
  run: HarnessRunRow,
  kind: CandidateKind,
  live: LiveVersions,
): CandidateKind | null {
  if (live.prompt !== run.baseVersion) return "prompt";
  return kind === "prompt" && live.playbook !== run.basePlaybookVersion ? "playbook" : null;
}

/**
 * The approved playbook as the SDK pull serves it. The switch of one project does not count here: a
 * failed read of a switch must not take the lessons from a live agent. Harness off for the whole
 * deployment does.
 */
export async function livePlaybook(
  projectId: string,
  db: HarnessDb = getDb(),
  offForAll: () => boolean = harnessOffForAll,
): Promise<LivePlaybook | null> {
  if (offForAll()) return null;
  const live = await livePlaybookOf(projectId, db);
  const text = live && playbookSection(live.playbook);
  return text ? { id: live.id, playbook: { version: live.version, text } } : null;
}

function refuse(code: ShipRefusal, message: string): Extract<ShipResult, { ok: false }> {
  return { ok: false, code, message };
}
