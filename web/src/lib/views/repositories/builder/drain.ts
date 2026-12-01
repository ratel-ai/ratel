import { getLogger } from "@/lib/platform/logger";
import { BUILD_VM_LABEL, WITHDRAWN } from "./build";
import type { BuildDrainDeps, SandboxBuild } from "./build-ports";
import {
  BUILD_LIMITS,
  type BuildReason,
  faithfulness,
  MAX_REPLAY_CASES,
  MIN_TRACES,
  type ReplayCase,
} from "./domain/state";

/** The builds one drain run reads. */
const MAX_OPEN = 50;
/** The builder phase belongs to the job; past its time and this slack, its job is gone. */
export const BUILDER_PHASE_BACKSTOP_MS = BUILD_LIMITS.builderMs + 10 * 60_000;
/** A queued build with no job runs again after this time. */
const REQUEUE_AFTER_MS = 5 * 60_000;

const logger = getLogger("repositories/builder");

/**
 * The drain step `simulated_sandbox_builds`: it moves the open builds on. A build that waits for traces is
 * queued when its agent key has 20. A build whose version is ready replays up to 20 real traces on
 * it; a build whose replay runs ended gets its faithfulness, turns `ready` and writes the builder's
 * notes on the tool simulators. A version that fails, or a phase past its time, fails the build,
 * and a version of a failed build is taken out of use.
 */
export async function advanceBuilds(
  deps: BuildDrainDeps,
): Promise<{ queued: number; ready: number; failed: number }> {
  const counts = { queued: 0, ready: 0, failed: 0 };
  for (const build of await deps.builds.open(MAX_OPEN)) {
    try {
      const moved = await advance(build, deps);
      if (moved) counts[moved] += 1;
    } catch (error) {
      const kind = error instanceof Error ? error.name : typeof error;
      logger.warn({ build_id: build.id, error_type: kind }, "build not advanced");
    }
  }
  return counts;
}

async function advance(
  build: SandboxBuild,
  deps: BuildDrainDeps,
): Promise<"queued" | "ready" | "failed" | null> {
  if (build.state === "waiting_for_traces") return waitForTraces(build, deps);
  if (build.state === "queued") return requeue(build, deps);
  if (build.state !== "building") return null;
  const since = (build.phaseAt ?? build.startedAt ?? build.createdAt).getTime();
  const elapsed = deps.now().getTime() - since;
  if (build.phase === "image") return image(build, elapsed, deps);
  if (build.phase === "replay") return replay(build, elapsed, deps);
  if (build.phase === "builder" && elapsed > BUILDER_PHASE_BACKSTOP_MS) return deadJob(build, deps);
  return null;
}

/**
 * A build still in its builder phase past the job's time: its job died (a worker that stopped), so
 * nothing ended its loan. The drain step deletes the build's VMs and revokes its push key, then
 * fails the build. The edition's model token works only in the builder phase, so it ends too. The
 * one drain run that moves the build settles the day's hold at the whole hold: the spend is unknown.
 */
async function deadJob(build: SandboxBuild, deps: BuildDrainDeps) {
  if (deps.vms) {
    const vms = deps.vms;
    for (const vm of await vms.listVms({ [BUILD_VM_LABEL]: build.id })) {
      await vms.deleteVm(vm.vmRef).catch((failure: unknown) => {
        // The VM's TTL still ends it.
        const kind = failure instanceof Error ? failure.name : typeof failure;
        logger.warn({ build_id: build.id, error_type: kind }, "builder vm not deleted");
      });
    }
  }
  if (build.buildKeyId) await deps.keys.revoke(build.buildKeyId);
  const moved = await fail(build, "error", deps);
  if (!moved) return null;
  const organizationId = await deps.organizationOf(build.projectId);
  if (organizationId) {
    const subject = { organizationId, projectId: build.projectId };
    const daily = await deps.limits.dailyBudgetUsd(subject, "repo_builder");
    if (daily !== null) {
      const day = (build.startedAt ?? build.createdAt).toISOString().slice(0, 10);
      const held: number = BUILD_LIMITS.budgetUsd;
      await deps.spend.settle(organizationId, day, held, held);
    }
  }
  return moved;
}

async function waitForTraces(build: SandboxBuild, deps: BuildDrainDeps) {
  const key = await deps.agentKeyOf(build.projectId, build.codeAgentId);
  if (!key || (await deps.traces.count(build.projectId, key)) < MIN_TRACES) return null;
  if (!(await deps.builds.move(build.id, ["waiting_for_traces"], "queued"))) return null;
  await deps.queue(build.projectId, build.id);
  return "queued" as const;
}

/**
 * A queued build whose job left it (another build of the agent ran) is queued again once that one
 * ended. `phaseAt` keeps when it was last queued, so one drain run does not queue it twice.
 */
async function requeue(build: SandboxBuild, deps: BuildDrainDeps) {
  const last = (build.phaseAt ?? build.createdAt).getTime();
  if (deps.now().getTime() - last < REQUEUE_AFTER_MS) return null;
  if (await deps.builds.runningFor(build.codeAgentId, build.id)) return null;
  await deps.builds.mark(build.id, { phaseAt: deps.now() });
  await deps.queue(build.projectId, build.id);
  return null;
}

async function image(build: SandboxBuild, elapsed: number, deps: BuildDrainDeps) {
  const versionId = build.sandboxVersionId;
  const status = versionId ? await deps.versions.status(build.projectId, versionId) : null;
  if (!versionId || status === null || status === "failed" || status === "retired") {
    return fail(build, "version_failed", deps);
  }
  if (status !== "ready") {
    return elapsed > BUILD_LIMITS.imageMs ? fail(build, "version_failed", deps) : null;
  }
  const key = await deps.agentKeyOf(build.projectId, build.codeAgentId);
  const organizationId = await deps.organizationOf(build.projectId);
  if (!key || !organizationId) return fail(build, "error", deps);
  const cases = await deps.traces.cases(build.projectId, key, MAX_REPLAY_CASES);
  const subject = { organizationId, projectId: build.projectId };
  const replay: ReplayCase[] = [];
  for (const c of cases) {
    const runId = await deps.replay.start(subject, versionId, c.input);
    replay.push({
      traceId: c.traceId,
      input: c.input,
      expected: c.toolCalls.map((call) => call.name),
      ...(runId ? { runId } : { actual: null }),
    });
  }
  await deps.builds.patch(build.id, { phase: "replay", phaseAt: deps.now(), replay });
  return null;
}

async function replay(build: SandboxBuild, elapsed: number, deps: BuildDrainDeps) {
  const cases = build.replay ?? [];
  const next: ReplayCase[] = [];
  let running = false;
  for (const c of cases) {
    if (c.actual !== undefined || !c.runId) {
      next.push(c);
      continue;
    }
    const result = await deps.replay.result(build.projectId, c.runId);
    if (result === "running") running = true;
    next.push(result === "running" ? c : { ...c, actual: result });
  }
  if (running && elapsed <= BUILD_LIMITS.replayMs) {
    await deps.builds.patch(build.id, { replay: next });
    return null;
  }
  // A run still going past the time counts as a miss.
  const ended = next.map((c) => (c.actual === undefined ? { ...c, actual: null } : c));
  const anyRan = ended.some((c) => Array.isArray(c.actual));
  if (ended.length > 0 && !anyRan) return fail(build, "replay_failed", deps, { replay: ended });
  const moved = await deps.builds.move(
    build.id,
    ["building"],
    "ready",
    { replay: ended, faithfulness: faithfulness(ended) },
    deps.now(),
  );
  if (!moved) return null;
  if (build.toolNotes?.length) {
    await deps.saveToolNotes(build.projectId, build.codeAgentId, build.toolNotes);
  }
  if (build.sandboxVersionId) {
    await deps.recordVersion(build, build.sandboxVersionId);
  }
  await deps.observeReady(build).catch(() => undefined);
  return "ready" as const;
}

async function fail(
  build: SandboxBuild,
  reason: BuildReason,
  deps: BuildDrainDeps,
  patch: Partial<Pick<SandboxBuild, "replay">> = {},
) {
  const moved = await deps.builds.move(
    build.id,
    ["building", "queued"],
    "failed",
    { reason, ...patch },
    deps.now(),
  );
  if (!moved) return null;
  if (build.sandboxVersionId) {
    await deps.versions.withdraw(build.projectId, build.sandboxVersionId, WITHDRAWN);
  }
  return "failed" as const;
}
