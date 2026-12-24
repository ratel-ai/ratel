import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { sandboxVersions } from "@/lib/views/sandboxes/schema";
import { codeAgents } from "../code-agents/schema";
import { projectRepositories } from "../schema";
import { agentKeyOf, spanTraceSource } from "./adapters/drizzle";
import {
  type BuildReason,
  type BuildState,
  REASON_TEXT,
  tracesNeeded,
  waitingReason,
} from "./domain/state";
import { sandboxBuilds } from "./schema";

type Db = Pick<ReturnType<typeof getDb>, "select" | "selectDistinct" | "insert" | "update">;

/**
 * One code agent whose sandbox is still being created: its newest build is not `ready` and it
 * has no ready sandbox yet. The sandbox list shows it as a "creating" row next to the sandboxes.
 */
export type PendingSandboxBuild = {
  buildId: string;
  codeAgentId: string;
  /** The code agent's name. */
  name: string;
  /** The repository's full name (`owner/name`), or null when the project no longer links it. */
  repository: string | null;
  /** `waiting_for_traces`, `queued`, `building` or `failed`. */
  state: Exclude<BuildState, "ready">;
  reason: BuildReason | null;
  /** Why it waits or failed, for a person. */
  reasonText: string | null;
  /** With `waiting_for_traces`: the traces still needed. */
  tracesNeeded: number | null;
  /** When the build started, else when it was asked for, as ISO 8601. */
  startedAt: string;
};

export type PendingDeps = {
  /** The traces of the code agent's linked agent key (0 without a key). */
  traceCount(projectId: string, codeAgentId: string): Promise<number>;
};

/** The most builds one read takes. */
const MAX_BUILDS = 500;

/**
 * The code agents of a project whose sandbox is being created, by name: one entry per code agent
 * whose newest build is not `ready` and that has no ready build with a ready sandbox version.
 */
export async function listPendingSandboxBuilds(
  projectId: string,
  db: Db = getDb(),
  deps: PendingDeps = defaultPendingDeps(db),
): Promise<PendingSandboxBuild[]> {
  const builds = await db
    .select({
      id: sandboxBuilds.id,
      codeAgentId: sandboxBuilds.codeAgentId,
      state: sandboxBuilds.state,
      reason: sandboxBuilds.reason,
      createdAt: sandboxBuilds.createdAt,
      startedAt: sandboxBuilds.startedAt,
      versionStatus: sandboxVersions.status,
    })
    .from(sandboxBuilds)
    .leftJoin(sandboxVersions, eq(sandboxVersions.id, sandboxBuilds.sandboxVersionId))
    .where(eq(sandboxBuilds.projectId, projectId))
    .orderBy(desc(sandboxBuilds.createdAt))
    .limit(MAX_BUILDS);
  const newest = new Map<string, (typeof builds)[number]>();
  const hasSandbox = new Set<string>();
  for (const build of builds) {
    if (!newest.has(build.codeAgentId)) newest.set(build.codeAgentId, build);
    if (build.state === "ready" && build.versionStatus === "ready") {
      hasSandbox.add(build.codeAgentId);
    }
  }
  const open = [...newest.values()].filter(
    (build) => build.state !== "ready" && !hasSandbox.has(build.codeAgentId),
  );
  if (open.length === 0) return [];
  const agents = await db
    .select({ id: codeAgents.id, name: codeAgents.name, repository: projectRepositories.fullName })
    .from(codeAgents)
    .leftJoin(
      projectRepositories,
      and(
        eq(projectRepositories.projectId, codeAgents.projectId),
        eq(projectRepositories.repositoryId, codeAgents.repositoryId),
      ),
    )
    .where(
      and(
        eq(codeAgents.projectId, projectId),
        inArray(
          codeAgents.id,
          open.map((build) => build.codeAgentId),
        ),
      ),
    );
  const entries = await Promise.all(
    open.flatMap((build) => {
      const agent = agents.find((a) => a.id === build.codeAgentId);
      return agent ? [entryOf(projectId, build, agent, deps)] : [];
    }),
  );
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The sandbox of each code agent of a project: the one of its newest build that made a version
 * which is still ready. A sandbox that a CI pushed names no agent, so it is not here.
 */
export async function sandboxesOfAgents(
  projectId: string,
  db: Db = getDb(),
): Promise<ReadonlyMap<string, string>> {
  const rows = await db
    .select({ id: sandboxBuilds.codeAgentId, config: sandboxVersions.config })
    .from(sandboxBuilds)
    .innerJoin(sandboxVersions, eq(sandboxVersions.id, sandboxBuilds.sandboxVersionId))
    .where(
      and(
        eq(sandboxBuilds.projectId, projectId),
        eq(sandboxBuilds.state, "ready"),
        eq(sandboxVersions.status, "ready"),
      ),
    )
    .orderBy(asc(sandboxBuilds.createdAt));
  // The newest is the last one, so it stays.
  return new Map(rows.map(({ id, config }) => [id, config.name]));
}

async function entryOf(
  projectId: string,
  build: {
    id: string;
    codeAgentId: string;
    state: BuildState;
    reason: BuildReason | null;
    createdAt: Date;
    startedAt: Date | null;
  },
  agent: { name: string; repository: string | null },
  deps: PendingDeps,
): Promise<PendingSandboxBuild> {
  let needed: number | null = null;
  let reasonText = build.reason ? REASON_TEXT[build.reason] : null;
  if (build.state === "waiting_for_traces") {
    const count = await deps.traceCount(projectId, build.codeAgentId);
    needed = tracesNeeded(count);
    reasonText = waitingReason(count);
  }
  return {
    buildId: build.id,
    codeAgentId: build.codeAgentId,
    name: agent.name,
    repository: agent.repository,
    state: build.state as PendingSandboxBuild["state"],
    reason: build.reason,
    reasonText,
    tracesNeeded: needed,
    startedAt: new Date(build.startedAt ?? build.createdAt).toISOString(),
  };
}

/** The trace count of a code agent's linked agent key, from the stored spans. */
export function defaultPendingDeps(db: Db): PendingDeps {
  const keyOf = agentKeyOf(db);
  const traces = spanTraceSource();
  return {
    async traceCount(projectId, codeAgentId) {
      const key = await keyOf(projectId, codeAgentId);
      return key ? traces.count(projectId, key) : 0;
    },
  };
}
