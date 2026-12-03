import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { sandboxes, sandboxVersions } from "@/lib/views/sandboxes/schema";
import { codeAgents } from "../code-agents/schema";
import { projectRepositories } from "../schema";
import { type NotifyError, type NotifyView, notifyForReader } from "./domain/notify";
import type { BuildKind } from "./domain/state";
import {
  type BuildReason,
  type BuildState,
  REASON_TEXT,
  tracesNeeded,
  waitingReason,
} from "./domain/state";
import { defaultPendingDeps, type PendingDeps } from "./pending";
import { sandboxBuilds } from "./schema";

type Db = Pick<ReturnType<typeof getDb>, "select" | "selectDistinct" | "insert" | "update">;

/** What the build page (`/project/<id>/sandbox-builds/<buildId>`) shows of one build. */
export type SandboxBuildPage = {
  id: string;
  codeAgentId: string;
  /** `simulated`, or `source`: Ratel builds the agent's Dockerfile (`Build on Ratel`). */
  kind: BuildKind;
  /** The commit it builds. */
  commitSha: string;
  /** The code agent's name. */
  name: string;
  /** `owner/name`, or null when the project no longer links the repository. */
  repository: string | null;
  state: BuildState;
  reason: BuildReason | null;
  /** Why it waits or failed, for a person. */
  reasonText: string | null;
  /** With `waiting_for_traces`: the traces still needed. */
  tracesNeeded: number | null;
  /** Whether the build left `queued`. */
  started: boolean;
  createdAt: string;
  /** The end of the builder's log, redacted. */
  log: string | null;
  /** Who hears of the end, as this reader sees it: whether the DM is theirs, never its person. */
  notify: NotifyView;
  notifiedAt: string | null;
  notifyError: NotifyError | null;
  /** The sandbox of a ready build, to open it. */
  sandboxName: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One build of this project for the build page, as `readerId` (an `externalId`) sees it, or null
 * for another project's build or a bad id.
 */
export async function getSandboxBuild(
  projectId: string,
  buildId: string,
  readerId: string,
  db: Db = getDb(),
  deps: PendingDeps = defaultPendingDeps(db),
): Promise<SandboxBuildPage | null> {
  if (!UUID.test(buildId)) return null;
  const [row] = await db
    .select({
      id: sandboxBuilds.id,
      codeAgentId: sandboxBuilds.codeAgentId,
      kind: sandboxBuilds.kind,
      commitSha: sandboxBuilds.commitSha,
      state: sandboxBuilds.state,
      reason: sandboxBuilds.reason,
      log: sandboxBuilds.log,
      notify: sandboxBuilds.notify,
      notifiedAt: sandboxBuilds.notifiedAt,
      notifyError: sandboxBuilds.notifyError,
      createdAt: sandboxBuilds.createdAt,
      startedAt: sandboxBuilds.startedAt,
      name: codeAgents.name,
      repository: projectRepositories.fullName,
      sandboxName: sandboxes.name,
    })
    .from(sandboxBuilds)
    .innerJoin(codeAgents, eq(codeAgents.id, sandboxBuilds.codeAgentId))
    .leftJoin(
      projectRepositories,
      and(
        eq(projectRepositories.projectId, codeAgents.projectId),
        eq(projectRepositories.repositoryId, codeAgents.repositoryId),
      ),
    )
    .leftJoin(sandboxVersions, eq(sandboxVersions.id, sandboxBuilds.sandboxVersionId))
    .leftJoin(sandboxes, eq(sandboxes.id, sandboxVersions.sandboxId))
    .where(and(eq(sandboxBuilds.id, buildId), eq(sandboxBuilds.projectId, projectId)));
  if (!row) return null;
  let needed: number | null = null;
  let reasonText = row.reason ? REASON_TEXT[row.reason] : null;
  if (row.state === "waiting_for_traces") {
    const count = await deps.traceCount(projectId, row.codeAgentId);
    needed = tracesNeeded(count);
    reasonText = waitingReason(count);
  }
  return {
    id: row.id,
    codeAgentId: row.codeAgentId,
    kind: row.kind,
    commitSha: row.commitSha,
    name: row.name,
    repository: row.repository,
    state: row.state,
    reason: row.reason,
    reasonText,
    tracesNeeded: needed,
    started: row.startedAt !== null,
    createdAt: row.createdAt.toISOString(),
    log: row.log,
    notify: notifyForReader(row.notify, readerId),
    notifiedAt: row.notifiedAt?.toISOString() ?? null,
    notifyError: row.notifyError,
    sandboxName: row.state === "ready" ? row.sandboxName : null,
  };
}
