import { SOURCE_BUILD_DEADLINE_MS } from "@/lib/views/sandboxes/image-build-job";
import type { BuildStore, SandboxBuild } from "../builder/build-ports";

/** Past its limit and this slack, the job of a source build is gone. */
export const SOURCE_BUILD_BACKSTOP_MS = SOURCE_BUILD_DEADLINE_MS + 10 * 60_000;
/** A queued source build with no job is queued again after this time. */
const REQUEUE_AFTER_MS = 5 * 60_000;

export type SourceDrainDeps = {
  builds: Pick<BuildStore, "mark" | "move" | "runningFor">;
  /** Queues the job `repository_source_build`. */
  queue(projectId: string, buildId: string): Promise<void>;
  now(): Date;
};

/**
 * The drain step's part of a source build: its job does the work, so the step only queues a build
 * that lost its job, and fails with `timeout` a build whose job is gone past the limit. Its version
 * is then not ready, so the last ready version stays active.
 */
export async function advanceSourceBuild(
  build: SandboxBuild,
  deps: SourceDrainDeps,
): Promise<"failed" | null> {
  const now = deps.now().getTime();
  if (build.state === "queued") {
    if (now - (build.phaseAt ?? build.createdAt).getTime() < REQUEUE_AFTER_MS) return null;
    if (await deps.builds.runningFor(build.codeAgentId, build.id)) return null;
    await deps.builds.mark(build.id, { phaseAt: deps.now() });
    await deps.queue(build.projectId, build.id);
    return null;
  }
  if (build.state !== "building") return null;
  if (now - (build.startedAt ?? build.createdAt).getTime() <= SOURCE_BUILD_BACKSTOP_MS) return null;
  const moved = await deps.builds.move(
    build.id,
    ["building"],
    "failed",
    { reason: "timeout" },
    deps.now(),
  );
  return moved ? "failed" : null;
}
