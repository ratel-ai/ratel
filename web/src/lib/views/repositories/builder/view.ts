import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { sandboxVersions } from "@/lib/views/sandboxes/schema";
import { codeAgents } from "../code-agents/schema";
import { toolSimulators } from "../simulators/schema";
import { agentKeyOf, createDrizzleBuildStore, spanTraceSource } from "./adapters/drizzle";
import type { SandboxBuild } from "./build-ports";
import type { BuildNotify } from "./domain/notify";
import { type BuildReason, type BuildState, REASON_TEXT, waitingReason } from "./domain/state";
import { requestBuild } from "./service";
import { requestBuildDeps, sandboxBuilderAvailable } from "./wiring";

type Db = Pick<ReturnType<typeof getDb>, "select" | "selectDistinct" | "insert" | "update">;

/** The most builds one view reads. */
const MAX_BUILDS = 200;
/** The end of the log a view shows. */
const LOG_TAIL_CHARS = 8_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One build as the settings page and the MCP tool show it. */
export type SandboxBuildView = {
  id: string;
  commitSha: string;
  trigger: string;
  pullRequest: number | null;
  state: BuildState;
  phase: string | null;
  reason: BuildReason | null;
  /** Why it waits or failed, for a person. */
  reasonText: string | null;
  spendUsd: number;
  faithfulness: number | null;
  log: string | null;
  sandboxVersionId: string | null;
  createdAt: string;
  finishedAt: string | null;
};

/** A `simulated` code agent with its builds, its active version and its simulated tools. */
export type SimulatedAgentView = {
  codeAgentId: string;
  name: string;
  folder: string;
  sandboxPath: string | null;
  latest: SandboxBuildView | null;
  /**
   * The version of the newest ready build of the default branch: what `Open sandbox` opens. With
   * none, the one of the newest ready build of a pull request.
   */
  active: { versionId: string; sandboxName: string; faithfulness: number | null } | null;
  tools: Array<{ name: string; source: string; exampleCount: number }>;
};

/**
 * The simulated code agents of a project with their newest build, active version and tools. The
 * text of `waiting_for_traces` says how many traces are still needed, in the window that ends `now`.
 */
export async function listSandboxBuilds(
  projectId: string,
  db: Db = getDb(),
  now: () => Date = () => new Date(),
): Promise<SimulatedAgentView[]> {
  const agents = await db
    .select({
      id: codeAgents.id,
      name: codeAgents.name,
      folder: codeAgents.folder,
      sandboxPath: codeAgents.sandboxPath,
    })
    .from(codeAgents)
    .where(
      and(
        eq(codeAgents.projectId, projectId),
        eq(codeAgents.sandboxPath, "simulated"),
        ne(codeAgents.status, "missing"),
      ),
    );
  if (agents.length === 0) return [];
  const builds = await createDrizzleBuildStore(db).recent(projectId, MAX_BUILDS);
  const ids = agents.map((agent) => agent.id);
  const tools = await db
    .select({
      codeAgentId: toolSimulators.codeAgentId,
      name: toolSimulators.toolName,
      source: toolSimulators.source,
      exampleCount: toolSimulators.exampleCount,
    })
    .from(toolSimulators)
    .where(inArray(toolSimulators.codeAgentId, ids))
    .orderBy(toolSimulators.toolName);
  const readyVersions = builds
    .filter((build) => build.state === "ready" && build.sandboxVersionId)
    .map((build) => build.sandboxVersionId as string);
  const names = readyVersions.length
    ? await db
        .select({
          id: sandboxVersions.id,
          sandboxId: sandboxVersions.sandboxId,
          config: sandboxVersions.config,
        })
        .from(sandboxVersions)
        .where(
          and(eq(sandboxVersions.projectId, projectId), inArray(sandboxVersions.id, readyVersions)),
        )
        .orderBy(desc(sandboxVersions.createdAt))
    : [];
  const keyOf = agentKeyOf(db);
  const traces = spanTraceSource(now);
  return Promise.all(
    agents.map(async (agent) => {
      const own = builds.filter((build) => build.codeAgentId === agent.id);
      const latest = own[0] ?? null;
      const made = own.filter((build) => build.state === "ready" && build.sandboxVersionId);
      const ready = made.find((build) => build.pullRequest === null) ?? made[0];
      const version = ready ? names.find((v) => v.id === ready.sandboxVersionId) : undefined;
      let waiting: string | null = null;
      if (latest?.state === "waiting_for_traces") {
        const key = await keyOf(projectId, agent.id);
        waiting = waitingReason(key ? await traces.count(projectId, key) : 0);
      }
      return {
        codeAgentId: agent.id,
        name: agent.name,
        folder: agent.folder,
        sandboxPath: agent.sandboxPath,
        latest: latest ? viewOf(latest, waiting) : null,
        active:
          ready && version
            ? {
                versionId: version.id,
                sandboxName: version.config.name,
                faithfulness: ready.faithfulness,
              }
            : null,
        tools: tools
          .filter((tool) => tool.codeAgentId === agent.id)
          .map(({ name, source, exampleCount }) => ({ name, source, exampleCount })),
      };
    }),
  );
}

/**
 * Why a build did not start: `not_simulated` for a code agent of another project or not on the
 * `simulated` path; `builder_unavailable` when the deployment has no builder (the open-source
 * edition).
 */
export type StartSandboxBuildResult =
  | { ok: true; build: SandboxBuildView }
  | { ok: false; reason: "not_simulated" | "builder_unavailable" };

/**
 * `Build again`: a build of a simulated code agent at the commit it was detected at, with who
 * hears of its end in Slack (`notify`, from `buildNotifyOf`). Without a builder in the deployment
 * no build is made.
 */
export async function startSandboxBuild(
  projectId: string,
  codeAgentId: string,
  options: {
    notify?: BuildNotify | null;
    by?: string | null;
    available?: (projectId: string) => boolean | Promise<boolean>;
  } = {},
  db: Db = getDb(),
): Promise<StartSandboxBuildResult> {
  if (!(await (options.available ?? sandboxBuilderAvailable)(projectId))) {
    return { ok: false, reason: "builder_unavailable" };
  }
  if (!UUID.test(codeAgentId)) return { ok: false, reason: "not_simulated" };
  const [agent] = await db
    .select({ sha: codeAgents.detectedAtSha, sandboxPath: codeAgents.sandboxPath })
    .from(codeAgents)
    .where(and(eq(codeAgents.id, codeAgentId), eq(codeAgents.projectId, projectId)));
  if (agent?.sandboxPath !== "simulated") return { ok: false, reason: "not_simulated" };
  const build = await requestBuild(
    {
      projectId,
      codeAgentId,
      commitSha: agent.sha,
      trigger: "manual",
      notify: options.notify,
      by: options.by,
    },
    requestBuildDeps(),
  );
  return { ok: true, build: viewOf(build, null) };
}

/**
 * Changes who hears of the end of a build of this project in Slack (null: nobody). False when the
 * project has no such build, or its end message is already sent.
 */
export function setSandboxBuildNotify(
  projectId: string,
  buildId: string,
  notify: BuildNotify | null,
  by: string | null,
  db: Db = getDb(),
): Promise<boolean> {
  return createDrizzleBuildStore(db).setNotify(projectId, buildId, notify, by);
}

function viewOf(build: SandboxBuild, waiting: string | null): SandboxBuildView {
  return {
    id: build.id,
    commitSha: build.commitSha,
    trigger: build.trigger,
    pullRequest: build.pullRequest,
    state: build.state,
    phase: build.phase,
    reason: build.reason,
    reasonText: waiting ?? (build.reason ? REASON_TEXT[build.reason] : null),
    spendUsd: build.spendUsd,
    faithfulness: build.faithfulness,
    log: build.log ? build.log.slice(-LOG_TAIL_CHARS) : null,
    sandboxVersionId: build.sandboxVersionId,
    createdAt: new Date(build.createdAt).toISOString(),
    finishedAt: build.finishedAt ? new Date(build.finishedAt).toISOString() : null,
  };
}
