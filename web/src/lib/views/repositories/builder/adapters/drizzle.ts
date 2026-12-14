import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { SandboxBuildCase, SandboxToolNote } from "@/lib/contracts/sandbox-builder";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { REPOSITORY_SANDBOX_BUILD_JOB } from "@/lib/jobs/kinds";
import { jobs } from "@/lib/jobs/schema";
import { generateApiKey } from "@/lib/platform/api-keys";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import { apiKeys } from "@/lib/platform/projects/schema";
import { sandboxes, sandboxVersions } from "@/lib/views/sandboxes/schema";
import { chAgentTraceCount, chAgentTraceIds, chCaseSpans } from "../../clickhouse-reads";
import { codeAgents } from "../../code-agents/schema";
import { codeAgentLinks } from "../../links/schema";
import { projectRepositories, repositoryCommits } from "../../schema";
import { createRecordingRedactor } from "../../simulators/domain/redact";
import { payloadValue } from "../../simulators/record";
import { toolSimulators } from "../../simulators/schema";
import type {
  BuildAgent,
  BuildKeys,
  BuildStore,
  BuildVersions,
  SandboxBuild,
  TraceSource,
} from "../build-ports";
import { sandboxBuilds } from "../schema";

type Db = Pick<ReturnType<typeof getDb>, "select" | "selectDistinct" | "insert" | "update">;

const TRACE_WINDOW_MS = 30 * 24 * 60 * 60_000;
/** The most of one value a case keeps. */
const MAX_VALUE_CHARS = 8_000;
const END_STATES = new Set(["ready", "failed"]);

/** `sandbox_builds` on Postgres. */
export function createDrizzleBuildStore(db: Db): BuildStore {
  return {
    async create(build) {
      const [row] = await db.insert(sandboxBuilds).values(build).returning();
      if (!row) throw new Error("The build was not written.");
      return row as SandboxBuild;
    },

    async get(buildId) {
      const [row] = await db.select().from(sandboxBuilds).where(eq(sandboxBuilds.id, buildId));
      return (row as SandboxBuild | undefined) ?? null;
    },

    async move(buildId, from, to, patch = {}, at = new Date()) {
      const times = {
        ...(to === "building" ? { startedAt: at } : {}),
        ...(END_STATES.has(to) ? { finishedAt: at, phase: null } : {}),
      };
      const moved = await db
        .update(sandboxBuilds)
        .set({ ...patch, ...times, state: to })
        .where(and(eq(sandboxBuilds.id, buildId), inArray(sandboxBuilds.state, [...from])))
        .returning({ id: sandboxBuilds.id });
      return moved.length > 0;
    },

    async patch(buildId, patch) {
      const changed = await db
        .update(sandboxBuilds)
        .set(patch)
        .where(and(eq(sandboxBuilds.id, buildId), eq(sandboxBuilds.state, "building")))
        .returning({ id: sandboxBuilds.id });
      return changed.length > 0;
    },

    async claim(buildId, at) {
      // One statement: two jobs of one code agent cannot both pass the check.
      const claimed = await db
        .update(sandboxBuilds)
        .set({ state: "building", phase: "builder", phaseAt: at, startedAt: at })
        .where(
          and(
            eq(sandboxBuilds.id, buildId),
            eq(sandboxBuilds.state, "queued"),
            sql`not exists (select 1 from sandbox_builds other where other.code_agent_id = ${sandboxBuilds.codeAgentId} and other.state = 'building')`,
          ),
        )
        .returning({ id: sandboxBuilds.id });
      return claimed.length > 0;
    },

    async claimReplay(buildId, at, stoppedBefore) {
      // One statement: two drain runs cannot both start the replay runs of a build.
      const claimed = await db
        .update(sandboxBuilds)
        .set({ phase: "replay", phaseAt: at, replay: null })
        .where(
          and(
            eq(sandboxBuilds.id, buildId),
            eq(sandboxBuilds.state, "building"),
            or(
              eq(sandboxBuilds.phase, "image"),
              and(
                eq(sandboxBuilds.phase, "replay"),
                isNull(sandboxBuilds.replay),
                lt(sandboxBuilds.phaseAt, stoppedBefore),
              ),
            ),
          ),
        )
        .returning({ id: sandboxBuilds.id });
      return claimed.length > 0;
    },

    async recordReplay(buildId, claimedAt, replay) {
      const recorded = await db
        .update(sandboxBuilds)
        .set({ replay })
        .where(
          and(
            eq(sandboxBuilds.id, buildId),
            eq(sandboxBuilds.state, "building"),
            eq(sandboxBuilds.phase, "replay"),
            isNull(sandboxBuilds.replay),
            eq(sandboxBuilds.phaseAt, claimedAt),
          ),
        )
        .returning({ id: sandboxBuilds.id });
      return recorded.length > 0;
    },

    async mark(buildId, patch) {
      await db
        .update(sandboxBuilds)
        .set(patch)
        .where(and(eq(sandboxBuilds.id, buildId), eq(sandboxBuilds.state, "queued")));
    },

    async open(limit) {
      const rows = await db
        .select()
        .from(sandboxBuilds)
        .where(inArray(sandboxBuilds.state, ["waiting_for_traces", "queued", "building"]))
        // Builds that run first, then queued ones: builds that wait for traces never starve them.
        .orderBy(
          sql`case ${sandboxBuilds.state} when 'building' then 0 when 'queued' then 1 else 2 end`,
          sandboxBuilds.createdAt,
        )
        .limit(limit);
      return rows as SandboxBuild[];
    },

    async pendingFor(codeAgentId, pullRequest) {
      const [row] = await db
        .select()
        .from(sandboxBuilds)
        .where(
          and(
            eq(sandboxBuilds.codeAgentId, codeAgentId),
            eq(sandboxBuilds.kind, "simulated"),
            inArray(sandboxBuilds.state, ["waiting_for_traces", "queued"]),
            pullRequest === null
              ? isNull(sandboxBuilds.pullRequest)
              : eq(sandboxBuilds.pullRequest, pullRequest),
          ),
        )
        .orderBy(desc(sandboxBuilds.createdAt))
        .limit(1);
      return (row as SandboxBuild | undefined) ?? null;
    },

    async retarget(buildId, commitSha, trigger) {
      const moved = await db
        .update(sandboxBuilds)
        .set({ commitSha, trigger })
        .where(
          and(
            eq(sandboxBuilds.id, buildId),
            inArray(sandboxBuilds.state, ["waiting_for_traces", "queued"]),
          ),
        )
        .returning({ id: sandboxBuilds.id });
      return moved.length > 0;
    },

    async runningFor(codeAgentId, exceptBuildId) {
      const [row] = await db
        .select({ id: sandboxBuilds.id })
        .from(sandboxBuilds)
        .where(
          and(
            eq(sandboxBuilds.codeAgentId, codeAgentId),
            eq(sandboxBuilds.state, "building"),
            ne(sandboxBuilds.id, exceptBuildId),
          ),
        )
        .limit(1);
      return Boolean(row);
    },

    async recent(projectId, limit) {
      const rows = await db
        .select()
        .from(sandboxBuilds)
        .where(eq(sandboxBuilds.projectId, projectId))
        .orderBy(desc(sandboxBuilds.createdAt))
        .limit(limit);
      return rows as SandboxBuild[];
    },

    async toNotify(limit) {
      const rows = await db
        .select()
        .from(sandboxBuilds)
        .where(
          and(
            inArray(sandboxBuilds.state, ["ready", "failed"]),
            isNotNull(sandboxBuilds.notify),
            isNull(sandboxBuilds.notifiedAt),
          ),
        )
        .orderBy(sandboxBuilds.finishedAt)
        .limit(limit);
      return rows as SandboxBuild[];
    },

    async claimNotify(buildId, at) {
      // One statement: two drain runs cannot both take the message.
      const claimed = await db
        .update(sandboxBuilds)
        .set({ notifiedAt: at })
        .where(and(eq(sandboxBuilds.id, buildId), isNull(sandboxBuilds.notifiedAt)))
        .returning({ id: sandboxBuilds.id });
      return claimed.length > 0;
    },

    async notifyFailed(buildId, reason) {
      await db
        .update(sandboxBuilds)
        .set({ notifyError: reason })
        .where(eq(sandboxBuilds.id, buildId));
    },

    async setNotify(projectId, buildId, notify, by) {
      const changed = await db
        .update(sandboxBuilds)
        .set({ notify, notifyError: null })
        .where(
          and(
            eq(sandboxBuilds.id, buildId),
            eq(sandboxBuilds.projectId, projectId),
            isNull(sandboxBuilds.notifiedAt),
            sql`(${sandboxBuilds.notify} is null or ${sandboxBuilds.notify}->>'kind' <> 'dm' or ${sandboxBuilds.notify}->>'userId' is not distinct from ${by})`,
          ),
        )
        .returning({ id: sandboxBuilds.id });
      return changed.length > 0;
    },
  };
}

/**
 * The running `repository_sandbox_build` jobs whose build is still in its builder phase and
 * started it after `since`: the job reaper spares them (`Registration.liveJobs`).
 */
export async function liveBuildJobIds(db: Db, since: Date): Promise<string[]> {
  const rows = await db
    .select({ id: jobs.id })
    .from(jobs)
    .innerJoin(sandboxBuilds, sql`${sandboxBuilds.id}::text = ${jobs.payload}->>'buildId'`)
    .where(
      and(
        eq(jobs.status, "running"),
        eq(jobs.kind, REPOSITORY_SANDBOX_BUILD_JOB),
        eq(sandboxBuilds.state, "building"),
        eq(sandboxBuilds.phase, "builder"),
        gte(sql`coalesce(${sandboxBuilds.phaseAt}, ${sandboxBuilds.startedAt})`, since),
      ),
    );
  return rows.map((row) => row.id);
}

/** The code agent of a build, with its linked agent key. */
export function buildAgentOf(db: Db) {
  return async (projectId: string, codeAgentId: string): Promise<BuildAgent | null> => {
    const [row] = await db
      .select({ agent: codeAgents, agentKey: codeAgentLinks.agentKey })
      .from(codeAgents)
      .leftJoin(codeAgentLinks, eq(codeAgentLinks.codeAgentId, codeAgents.id))
      .where(and(eq(codeAgents.id, codeAgentId), eq(codeAgents.projectId, projectId)));
    if (!row) return null;
    const { agent } = row;
    return {
      repositoryId: agent.repositoryId,
      agentKey: row.agentKey ?? null,
      facts: {
        name: agent.name,
        folder: agent.folder,
        language: agent.language,
        entryPoint: agent.entryPoint,
        framework: agent.framework,
        model: agent.model,
        prompts: agent.prompts,
        tools: agent.tools,
      },
    };
  };
}

/** The traces of an agent key in `otel_spans`, as replay cases. */
export function spanTraceSource(db: Db, now: () => Date = () => new Date()): TraceSource {
  const redactor = createRecordingRedactor();
  return {
    async count(projectId, agentKey) {
      const client = await telemetryReadClient();
      if (client)
        return chAgentTraceCount(
          client,
          projectId,
          agentKey,
          new Date(now().getTime() - TRACE_WINDOW_MS),
        );
      const [row] = await db
        .select({ n: sql<number>`count(distinct ${otelSpans.traceId})::int` })
        .from(otelSpans)
        .where(
          and(
            eq(otelSpans.projectId, projectId),
            eq(otelSpans.agentKey, agentKey),
            gte(otelSpans.startedAt, new Date(now().getTime() - TRACE_WINDOW_MS)),
          ),
        );
      return row?.n ?? 0;
    },

    async cases(projectId, agentKey, limit) {
      const client = await telemetryReadClient();
      const since = new Date(now().getTime() - TRACE_WINDOW_MS);
      const traces = client
        ? (await chAgentTraceIds(client, projectId, agentKey, since, limit)).map((traceId) => ({
            traceId,
          }))
        : await db
            .select({ traceId: otelSpans.traceId })
            .from(otelSpans)
            .where(
              and(
                eq(otelSpans.projectId, projectId),
                eq(otelSpans.agentKey, agentKey),
                gte(otelSpans.startedAt, since),
              ),
            )
            .groupBy(otelSpans.traceId)
            .orderBy(desc(sql`max(${otelSpans.startedAt})`))
            .limit(limit);
      if (traces.length === 0) return [];
      const spans = client
        ? await chCaseSpans(
            client,
            projectId,
            traces.map((t) => t.traceId),
          )
        : await db
            .select({
              traceId: otelSpans.traceId,
              tool: sql<string | null>`${otelSpans.attributes}->>'gen_ai.tool.name'`,
              args: sql<unknown>`${otelSpans.attributes}->'gen_ai.tool.call.arguments'`,
              result: sql<unknown>`${otelSpans.attributes}->'gen_ai.tool.call.result'`,
              input: sql<unknown>`${otelSpans.attributes}->'gen_ai.input.messages'`,
              output: sql<unknown>`${otelSpans.attributes}->'gen_ai.output.messages'`,
            })
            .from(otelSpans)
            .where(
              and(
                eq(otelSpans.projectId, projectId),
                inArray(
                  otelSpans.traceId,
                  traces.map((t) => t.traceId),
                ),
              ),
            )
            .orderBy(otelSpans.startedAt);
      return traces.map(({ traceId }) => {
        const own = spans.filter((span) => span.traceId === traceId);
        const firstInput = own.find((span) => span.input != null)?.input;
        const lastOutput = [...own].reverse().find((span) => span.output != null)?.output;
        const testCase: SandboxBuildCase = {
          traceId,
          input: { messages: userMessages(payloadValue(firstInput)) },
          toolCalls: own
            .filter((span) => span.tool)
            .map((span) => ({
              name: span.tool ?? "",
              args: cut(payloadValue(span.args)),
              result: cut(payloadValue(span.result)),
            })),
          output: cut(payloadValue(lastOutput) ?? null),
        };
        return redactor.json(testCase);
      });
    },
  };
}

/** A project API key for one build: it pushes versions and reads them, nothing else. */
export function buildKeys(db: Db): BuildKeys {
  return {
    async create(projectId, name) {
      const key = generateApiKey();
      const [row] = await db
        .insert(apiKeys)
        .values({
          projectId,
          name,
          keyHash: key.hash,
          keyPrefix: key.prefix,
          scopes: ["sandboxes:write", "sandboxes:read"],
          // A build ends within its job's time; the key ends soon after in any case.
          expiresAt: new Date(Date.now() + 2 * 60 * 60_000),
        })
        .returning({ id: apiKeys.id });
      if (!row) throw new Error("The build key was not written.");
      return { id: row.id, plaintext: key.plaintext };
    },
    async revoke(keyId) {
      await db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, keyId));
    },
  };
}

/** The versions a build reads and withdraws. */
export function buildVersions(db: Db): BuildVersions {
  return {
    async pushedWith(projectId, keyId) {
      const [row] = await db
        .select({ id: sandboxVersions.id, status: sandboxVersions.status })
        .from(sandboxVersions)
        .where(and(eq(sandboxVersions.projectId, projectId), eq(sandboxVersions.apiKeyId, keyId)))
        .orderBy(desc(sandboxVersions.createdAt))
        .limit(1);
      return row ?? null;
    },
    async status(projectId, versionId) {
      const [row] = await db
        .select({ status: sandboxVersions.status })
        .from(sandboxVersions)
        .where(and(eq(sandboxVersions.projectId, projectId), eq(sandboxVersions.id, versionId)));
      return row?.status ?? null;
    },
    async sandboxOf(projectId, versionId) {
      const [row] = await db
        .select({ name: sandboxes.name })
        .from(sandboxVersions)
        .innerJoin(sandboxes, eq(sandboxes.id, sandboxVersions.sandboxId))
        .where(and(eq(sandboxVersions.projectId, projectId), eq(sandboxVersions.id, versionId)));
      return row?.name ?? null;
    },
    async agentSandbox(projectId, codeAgentId) {
      const [row] = await db
        .select({ name: sandboxes.name })
        .from(sandboxBuilds)
        .innerJoin(sandboxVersions, eq(sandboxVersions.id, sandboxBuilds.sandboxVersionId))
        .innerJoin(sandboxes, eq(sandboxes.id, sandboxVersions.sandboxId))
        .where(
          and(eq(sandboxBuilds.projectId, projectId), eq(sandboxBuilds.codeAgentId, codeAgentId)),
        )
        .orderBy(desc(sandboxVersions.createdAt))
        .limit(1);
      return row?.name ?? null;
    },
    async sandboxOfOtherAgent(projectId, name, codeAgentId) {
      const [row] = await db
        .select({ id: sandboxBuilds.id })
        .from(sandboxBuilds)
        .innerJoin(sandboxVersions, eq(sandboxVersions.id, sandboxBuilds.sandboxVersionId))
        .innerJoin(sandboxes, eq(sandboxes.id, sandboxVersions.sandboxId))
        .where(
          and(
            eq(sandboxBuilds.projectId, projectId),
            ne(sandboxBuilds.codeAgentId, codeAgentId),
            eq(sandboxes.name, name),
          ),
        )
        .limit(1);
      return row !== undefined;
    },
    async withdraw(projectId, versionId, reason) {
      await db
        .update(sandboxVersions)
        .set({ status: "failed", reason })
        .where(
          and(
            eq(sandboxVersions.projectId, projectId),
            eq(sandboxVersions.id, versionId),
            inArray(sandboxVersions.status, ["uploading", "uploaded", "preparing", "ready"]),
          ),
        );
    },
  };
}

/** The code agents of a repository on the `simulated` path, not missing. */
export function simulatedAgentsOf(db: Db) {
  return async (projectId: string, repositoryId: number) =>
    db
      .select({ id: codeAgents.id, folder: codeAgents.folder })
      .from(codeAgents)
      .where(
        and(
          eq(codeAgents.projectId, projectId),
          eq(codeAgents.repositoryId, repositoryId),
          eq(codeAgents.sandboxPath, "simulated"),
          ne(codeAgents.status, "missing"),
        ),
      );
}

/** The linked agent key of a code agent. */
export function agentKeyOf(db: Db) {
  return async (projectId: string, codeAgentId: string): Promise<string | null> => {
    const [row] = await db
      .select({ agentKey: codeAgentLinks.agentKey })
      .from(codeAgentLinks)
      .where(
        and(eq(codeAgentLinks.projectId, projectId), eq(codeAgentLinks.codeAgentId, codeAgentId)),
      );
    return row?.agentKey ?? null;
  };
}

/** Writes the builder's notes and sources on the tool simulators of a code agent. */
export function toolNotesWriter(db: Db) {
  return async (projectId: string, codeAgentId: string, notes: SandboxToolNote[]) => {
    // The row takes the source of the build result as it is: what answers the tool in the
    // version the build made. The drain step `tool_recordings` moves it later with the recordings.
    for (const note of notes) {
      await db
        .insert(toolSimulators)
        .values({
          projectId,
          codeAgentId,
          toolName: note.name,
          notes: note.notes,
          source: note.source,
        })
        .onConflictDoUpdate({
          target: [toolSimulators.codeAgentId, toolSimulators.toolName],
          set: { notes: note.notes, source: note.source, updatedAt: new Date() },
        });
    }
  };
}

/**
 * Records the version a ready build made on its commit. A commit Ratel never recorded, of a build
 * that is not of a pull request, is recorded on the default branch of the agent's repository: the
 * before/after of a pull request finds its version there.
 */
export function commitVersionWriter(db: Db) {
  return async (
    build: Pick<SandboxBuild, "projectId" | "codeAgentId" | "commitSha" | "pullRequest">,
    versionId: string,
  ) => {
    const updated = await db
      .update(repositoryCommits)
      .set({ status: "ready", sandboxVersionId: versionId, updatedAt: new Date() })
      .where(
        and(
          eq(repositoryCommits.projectId, build.projectId),
          eq(repositoryCommits.sha, build.commitSha),
        ),
      )
      .returning({ id: repositoryCommits.id });
    if (updated.length > 0 || build.pullRequest !== null) return;
    const [link] = await db
      .select({
        repositoryId: projectRepositories.repositoryId,
        defaultBranch: projectRepositories.defaultBranch,
      })
      .from(codeAgents)
      .innerJoin(
        projectRepositories,
        and(
          eq(projectRepositories.projectId, codeAgents.projectId),
          eq(projectRepositories.repositoryId, codeAgents.repositoryId),
        ),
      )
      .where(and(eq(codeAgents.id, build.codeAgentId), eq(codeAgents.projectId, build.projectId)));
    if (!link) return;
    await db
      .insert(repositoryCommits)
      .values({
        projectId: build.projectId,
        repositoryId: link.repositoryId,
        sha: build.commitSha,
        branch: link.defaultBranch,
        title: "Simulated sandbox build",
        status: "ready",
        sandboxVersionId: versionId,
        source: "build",
      })
      .onConflictDoNothing();
  };
}

/** The tool call names of a run's response, as the replay compares them. */
export function toolCallNames(response: { toolCalls?: Array<{ name: string }> } | null): string[] {
  return (response?.toolCalls ?? []).map((call) => call.name);
}

function userMessages(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (m) => m && typeof m === "object" && (m as { role?: unknown }).role === "user",
  );
}

function cut(value: unknown): unknown {
  const text = JSON.stringify(value) ?? "null";
  return text.length <= MAX_VALUE_CHARS ? value : `${text.slice(0, MAX_VALUE_CHARS)}…`;
}
