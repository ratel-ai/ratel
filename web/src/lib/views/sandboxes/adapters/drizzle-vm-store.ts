import { and, asc, desc, eq, gt, inArray, lt, ne, or, sql } from "drizzle-orm";
import type { UsageRefusal } from "@/lib/contracts/usage-limits";
import type { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import { VM_START_TIMEOUT_MS } from "../ports/sandbox-provider";
import type { RunVm, VmClaim, VmStartCheck, VmStore } from "../ports/vm-store";
import { sandboxRuns, sandboxVms } from "../schema";

type Db = Pick<ReturnType<typeof getDb>, "select" | "update" | "transaction">;

export function createDrizzleVmStore(db: Db): VmStore {
  return {
    claim(claim, check) {
      return db.transaction(async (tx) => {
        // One claim of a project at a time, so the counts below are right.
        await lockProject(tx, claim.projectId);
        const active = sql<number>`(select count(*) from ${sandboxRuns} where ${sandboxRuns.vmId} = ${sandboxVms.id} and ${sandboxRuns.status} in ('queued', 'running'))`;
        // A `starting` VM of a run has a run: the prepare and smoke VMs of a build have none. A
        // start older than its time budget ended with its process.
        const startingSince = new Date(claim.now.getTime() - VM_START_TIMEOUT_MS);
        const live = and(
          eq(sandboxVms.versionId, claim.versionId),
          or(
            eq(sandboxVms.state, "ready"),
            and(
              eq(sandboxVms.state, "starting"),
              gt(sandboxVms.startedAt, startingSince),
              sql`exists (select 1 from ${sandboxRuns} where ${sandboxRuns.vmId} = ${sandboxVms.id})`,
            ),
          ),
          gt(sandboxVms.startedAt, claim.startedAfter),
        );
        const [warm] = await tx
          .select()
          .from(sandboxVms)
          .where(and(live, lt(active, claim.maxRuns)))
          // A ready VM first, then the VM used last: the warmest.
          .orderBy(sql`${sandboxVms.state} = 'ready' desc`, desc(sandboxVms.lastUsedAt))
          .limit(1);
        if (warm) {
          await assign(tx, claim.runId, warm.id);
          return { ok: true as const, vm: toVm(warm), isNew: false };
        }
        const full = claim.whenFull === "queue" ? await tx.$count(sandboxVms, live) : 0;
        const busy = { ok: false as const, busy: true as const };
        if (full >= (claim.maxVms ?? 1)) return busy;
        const started = await countedStart(tx, claim, (starts) => check(starts, full > 0));
        // The run can wait for a place in a live VM, so a used budget does not refuse it.
        if (!started.ok) return full > 0 ? busy : started;
        await assign(tx, claim.runId, started.vm.id);
        return { ...started, isNew: true };
      });
    },

    claimStart(start, check) {
      return db.transaction(async (tx) => {
        await lockProject(tx, start.projectId);
        return countedStart(tx, start, check);
      });
    },

    async markReady(vmId, vmRef, now) {
      await db
        .update(sandboxVms)
        .set({ vmRef, state: "ready", lastUsedAt: now })
        .where(and(eq(sandboxVms.id, vmId), eq(sandboxVms.state, "starting")));
    },

    async touch(vmId, now) {
      await db
        .update(sandboxVms)
        .set({ lastUsedAt: now })
        .where(and(eq(sandboxVms.id, vmId), lt(sandboxVms.lastUsedAt, now)));
    },

    async markDeleted(vmId, now) {
      await db
        .update(sandboxVms)
        .set({ state: "deleted", deletedAt: now })
        .where(and(eq(sandboxVms.id, vmId), ne(sandboxVms.state, "deleted")));
    },

    async markStartFailed(vmId, now) {
      await db
        .update(sandboxVms)
        .set({ state: "deleted", deletedAt: now, startFailed: true })
        .where(and(eq(sandboxVms.id, vmId), eq(sandboxVms.state, "starting")));
    },

    async get(vmId) {
      const [row] = await db.select().from(sandboxVms).where(eq(sandboxVms.id, vmId));
      return row ? toVm(row) : null;
    },

    async listIdle(idleSince, startingSince, limit) {
      const rows = await db
        .select()
        .from(sandboxVms)
        .where(idle(idleSince, startingSince))
        .orderBy(asc(sandboxVms.lastUsedAt))
        .limit(limit);
      return rows.map(toVm);
    },

    retireIdle(vm, idleSince, startingSince, now) {
      return db.transaction(async (tx) => {
        // A claim that came first has its run on the VM now, so the VM is not idle.
        await lockProject(tx, vm.projectId);
        const marked = await tx
          .update(sandboxVms)
          .set({ state: "deleted", deletedAt: now })
          .where(and(eq(sandboxVms.id, vm.id), idle(idleSince, startingSince)))
          .returning({ id: sandboxVms.id });
        return marked.length > 0;
      });
    },

    async live(vmIds) {
      if (vmIds.length === 0) return new Set();
      const rows = await db
        .select({ id: sandboxVms.id })
        .from(sandboxVms)
        .where(and(inArray(sandboxVms.id, [...vmIds]), ne(sandboxVms.state, "deleted")));
      return new Set(rows.map(({ id }) => id));
    },
  };
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** The lock of the VMs of one project, to the end of the transaction. */
async function lockProject(tx: Tx, projectId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`sandbox_vms:${projectId}`}, 0))`,
  );
}

/**
 * A new `starting` VM row when `check` passes with the {@link VmStartCounts}. The lock of the
 * account makes the counts of all projects right: starts are few, so one at a time is cheap. Each
 * caller holds the lock of its project first, so the order of the locks is always the same.
 */
async function countedStart(
  tx: Tx,
  start: Pick<VmClaim, "projectId" | "versionId" | "now">,
  check: VmStartCheck,
): Promise<{ ok: true; vm: RunVm } | UsageRefusal> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('sandbox_vms:account', 0))`);
  const today = sql`${sandboxVms.startedAt} >= date_trunc('day', now(), 'UTC')`;
  const organization = sql`(select ${projects.organizationId} from ${projects} where ${projects.id} = ${start.projectId})`;
  const [counts] = await tx
    .select({
      project: sql<number>`(count(*) filter (where ${sandboxVms.projectId} = ${start.projectId} and ${today}))::int`,
      organization: sql<number>`(count(*) filter (where ${today} and ${sandboxVms.projectId} in (select ${projects.id} from ${projects} where ${projects.organizationId} = ${organization})))::int`,
      accountMinute: sql<number>`(count(*) filter (where ${sandboxVms.startedAt} > now() - interval '1 minute'))::int`,
      accountHour: sql<number>`(count(*) filter (where ${sandboxVms.startedAt} > now() - interval '1 hour'))::int`,
      accountDay: sql<number>`(count(*) filter (where ${today}))::int`,
    })
    .from(sandboxVms)
    .where(
      and(
        sql`${sandboxVms.startedAt} >= least(date_trunc('day', now(), 'UTC'), now() - interval '1 hour')`,
        // A start that the provider did not do gave its unit back.
        eq(sandboxVms.startFailed, false),
      ),
    );
  const checked = await check(
    counts ?? { project: 0, organization: 0, accountMinute: 0, accountHour: 0, accountDay: 0 },
  );
  if (!checked.ok) return checked;
  const [row] = await tx
    .insert(sandboxVms)
    .values({
      projectId: start.projectId,
      versionId: start.versionId,
      startedAt: start.now,
      lastUsedAt: start.now,
    })
    .returning();
  if (!row) throw new Error("the vm row is missing");
  return { ok: true, vm: toVm(row) };
}

/**
 * `ready` with no active run and not used since `idleSince`, or `starting` since before
 * `startingSince`.
 */
function idle(idleSince: Date, startingSince: Date) {
  const noActiveRun = sql`not exists (select 1 from ${sandboxRuns} where ${sandboxRuns.vmId} = ${sandboxVms.id} and ${sandboxRuns.status} in ('queued', 'running'))`;
  return or(
    and(eq(sandboxVms.state, "ready"), lt(sandboxVms.lastUsedAt, idleSince), noActiveRun),
    and(eq(sandboxVms.state, "starting"), lt(sandboxVms.startedAt, startingSince)),
  );
}

async function assign(tx: Tx, runId: string, vmId: string) {
  await tx.update(sandboxRuns).set({ vmId }).where(eq(sandboxRuns.id, runId));
}

function toVm(row: typeof sandboxVms.$inferSelect): RunVm {
  return {
    id: row.id,
    projectId: row.projectId,
    versionId: row.versionId,
    vmRef: row.vmRef,
    state: row.state as RunVm["state"],
    startedAt: row.startedAt,
    lastUsedAt: row.lastUsedAt,
  };
}
