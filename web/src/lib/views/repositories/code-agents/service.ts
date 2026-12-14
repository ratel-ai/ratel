import { and, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { REPOSITORY_DETECT_JOB } from "@/lib/jobs/kinds";
import { jobs } from "@/lib/jobs/schema";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { chAgentKeys } from "../clickhouse-reads";
import { codeAgentLinkConflicts, codeAgentLinks } from "../links/schema";
import type { Candidate, LinkSource, Reason, UnlinkedKind } from "../links/score";
import { projectRepositories } from "../schema";
import type { ImageSource } from "../source-build/image-source";
import type { CodeAgentPrompt, CodeAgentTool } from "./domain/facts";
import { TOOL_KINDS } from "./domain/facts";
import { EDITABLE_FIELDS, type ManualFields } from "./domain/merge";
import { queueDetection } from "./queue";
import { codeAgents } from "./schema";
import { type DetectionStatus, latestByRepository } from "./status";

/**
 * The code agents as Settings > Repositories and the MCP tools `code_agent_*` read and correct
 * them. A correction writes the field and names it in `manual`, so no detection overwrites it. A
 * chosen agent key is a `manual` link; `null` drops the link, and the scoring decides again.
 */

type Db = Pick<
  ReturnType<typeof getDb>,
  "select" | "selectDistinct" | "update" | "insert" | "delete"
>;

export type CodeAgentView = {
  id: string;
  repositoryId: number;
  /** `owner/name`, or null for a repository the project no longer links. */
  repository: string | null;
  folder: string;
  language: string;
  /** The agent key of the traces that its code sets at `entryPoint`; null for an agent found by its folder. */
  codeKey: string | null;
  name: string;
  entryPoint: string;
  framework: string;
  model: string | null;
  prompts: CodeAgentPrompt[];
  tools: CodeAgentTool[];
  dockerfilePath: string | null;
  configPath: string | null;
  sandboxPath: string | null;
  /** Where the image of an `image` agent comes from; null is `ci`. */
  imageSource: ImageSource | null;
  status: string;
  detectedAtSha: string;
  detectedAt: string;
  /** The fields the customer fixed. */
  manualFields: string[];
  link: {
    agentKey: string;
    source: LinkSource;
    confidence: number;
    /** Why the scoring linked it ([] for a manual link). */
    reasons: Reason[];
    /** The keys that run under its turn and follow its link. */
    subAgents: string[];
  } | null;
  /** Why the last scoring run left it unlinked; null when it has a link or never ran. */
  unlinked: { kind: UnlinkedKind; text: string; candidates: Candidate[] } | null;
};

export type CodeAgentList = {
  agents: CodeAgentView[];
  /** The agent keys of the project's spans in the last 30 days, to choose a link from. */
  agentKeys: string[];
  /** The last detection of each repository, by repository id: what it found or could not read. */
  detections?: Record<number, DetectionStatus>;
};

const KEY_WINDOW_MS = 30 * 24 * 60 * 60_000;
const MAX_KEYS = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const nullableText = z.string().trim().min(1).max(500).nullable();

/** What a correction may change. Every field is optional; an empty correction changes nothing. */
export const codeAgentPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    entryPoint: z.string().trim().min(1).max(500),
    framework: z.string().trim().min(1).max(100),
    model: nullableText,
    prompts: z
      .array(z.object({ name: z.string().trim().min(1).max(200), text: z.string().max(20_000) }))
      .max(20),
    tools: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(200),
          description: z.string().max(2_000).nullable(),
          schema: z.unknown(),
          kind: z.enum(TOOL_KINDS as [CodeAgentTool["kind"], ...CodeAgentTool["kind"][]]),
        }),
      )
      .max(100),
    dockerfilePath: nullableText,
    configPath: nullableText,
    agentKey: z.string().trim().min(1).max(200).nullable(),
  })
  .partial()
  .strict();

export type CodeAgentPatch = z.infer<typeof codeAgentPatchSchema>;

/** How many detection jobs the status reads, newest first: enough for every linked repository. */
const DETECTION_ROWS = 200;

/** The last detection of each repository of the project, by repository id. */
export async function listDetectionStatuses(
  projectId: string,
  db: Db = getDb(),
): Promise<Record<number, DetectionStatus>> {
  const rows = await db
    .select({
      status: jobs.status,
      result: jobs.result,
      payload: jobs.payload,
      finishedAt: jobs.finishedAt,
    })
    .from(jobs)
    .where(and(eq(jobs.projectId, projectId), eq(jobs.kind, REPOSITORY_DETECT_JOB)))
    .orderBy(desc(jobs.createdAt))
    .limit(DETECTION_ROWS);
  return latestByRepository(rows);
}

/** The project's code agents with their links, missing ones last. */
export async function listCodeAgents(
  projectId: string,
  options: { repositoryId?: number; now?: Date } = {},
  db: Db = getDb(),
): Promise<CodeAgentList> {
  const rows = await db
    .select({
      agent: codeAgents,
      repository: projectRepositories.fullName,
      linkKey: codeAgentLinks.agentKey,
      linkSource: codeAgentLinks.source,
      linkConfidence: codeAgentLinks.confidence,
      linkReasons: codeAgentLinks.reasons,
      linkSubAgents: codeAgentLinks.subAgents,
      unlinkedKind: codeAgentLinkConflicts.kind,
      unlinkedText: codeAgentLinkConflicts.text,
      unlinkedCandidates: codeAgentLinkConflicts.candidates,
    })
    .from(codeAgents)
    .leftJoin(
      projectRepositories,
      and(
        eq(projectRepositories.projectId, codeAgents.projectId),
        eq(projectRepositories.repositoryId, codeAgents.repositoryId),
      ),
    )
    .leftJoin(codeAgentLinks, eq(codeAgentLinks.codeAgentId, codeAgents.id))
    .leftJoin(codeAgentLinkConflicts, eq(codeAgentLinkConflicts.codeAgentId, codeAgents.id))
    .where(
      and(
        eq(codeAgents.projectId, projectId),
        options.repositoryId === undefined
          ? undefined
          : eq(codeAgents.repositoryId, options.repositoryId),
      ),
    )
    .orderBy(
      sql`${codeAgents.status} = 'missing'`,
      codeAgents.repositoryId,
      codeAgents.folder,
      codeAgents.language,
      codeAgents.agentKey,
    );
  const since = new Date((options.now ?? new Date()).getTime() - KEY_WINDOW_MS);
  const client = await telemetryReadClient();
  const keys = client
    ? (await chAgentKeys(client, projectId, since, MAX_KEYS)).map((agentKey) => ({ agentKey }))
    : await db
        .select({ agentKey: sql<string>`${otelSpans.agentKey}` })
        .from(otelSpans)
        .where(
          and(
            eq(otelSpans.projectId, projectId),
            sql`${otelSpans.agentKey} is not null`,
            gte(otelSpans.startedAt, since),
          ),
        )
        .groupBy(otelSpans.agentKey)
        .orderBy(desc(sql`count(*)`))
        .limit(MAX_KEYS);
  return {
    agents: rows.map((row) => ({
      ...viewOf(row),
    })),
    agentKeys: keys.map((row) => row.agentKey).sort(),
    detections: Object.fromEntries(
      Object.entries(await listDetectionStatuses(projectId, db)).filter(
        ([id]) => options.repositoryId === undefined || Number(id) === options.repositoryId,
      ),
    ),
  };
}

type AgentRow = {
  agent: typeof codeAgents.$inferSelect;
  repository: string | null;
  linkKey: string | null;
  linkSource: LinkSource | null;
  linkConfidence: number | null;
  linkReasons: Reason[] | null;
  linkSubAgents: string[] | null;
  unlinkedKind: UnlinkedKind | null;
  unlinkedText: string | null;
  unlinkedCandidates: Candidate[] | null;
};

function viewOf(row: AgentRow): CodeAgentView {
  return {
    id: row.agent.id,
    repositoryId: row.agent.repositoryId,
    repository: row.repository,
    folder: row.agent.folder,
    language: row.agent.language,
    codeKey: row.agent.agentKey || null,
    name: row.agent.name,
    entryPoint: row.agent.entryPoint,
    framework: row.agent.framework,
    model: row.agent.model,
    prompts: row.agent.prompts,
    tools: row.agent.tools,
    dockerfilePath: row.agent.dockerfilePath,
    configPath: row.agent.configPath,
    sandboxPath: row.agent.sandboxPath,
    imageSource: row.agent.imageSource,
    status: row.agent.status,
    detectedAtSha: row.agent.detectedAtSha,
    detectedAt: row.agent.detectedAt.toISOString(),
    manualFields: Object.keys(row.agent.manual),
    link:
      row.linkKey && row.linkSource && row.linkConfidence !== null
        ? {
            agentKey: row.linkKey,
            source: row.linkSource,
            confidence: row.linkConfidence,
            reasons: row.linkReasons ?? [],
            subAgents: row.linkSubAgents ?? [],
          }
        : null,
    unlinked:
      !row.linkKey && row.unlinkedKind && row.unlinkedText
        ? {
            kind: row.unlinkedKind,
            text: row.unlinkedText,
            candidates: row.unlinkedCandidates ?? [],
          }
        : null,
  };
}

/**
 * Corrects a code agent: each given field is written and kept as the customer's; `agentKey` sets
 * a manual link (or, `null`, drops the link). Null when the project has no such code agent.
 */
export async function updateCodeAgent(
  projectId: string,
  codeAgentId: string,
  patch: CodeAgentPatch,
  now: Date = new Date(),
  db: Db = getDb(),
): Promise<{ changed: string[] } | null> {
  if (!UUID.test(codeAgentId)) return null;
  const [agent] = await db
    .select({ id: codeAgents.id })
    .from(codeAgents)
    .where(and(eq(codeAgents.projectId, projectId), eq(codeAgents.id, codeAgentId)));
  if (!agent) return null;
  const { agentKey, ...rest } = patch;
  const fields: ManualFields = {};
  for (const field of EDITABLE_FIELDS) {
    if (field in rest) Object.assign(fields, { [field]: rest[field] });
  }
  const changed = Object.keys(fields);
  if (changed.length > 0) {
    await db
      .update(codeAgents)
      .set({
        ...fields,
        manual: sql`${codeAgents.manual} || ${JSON.stringify(fields)}::jsonb`,
        updatedAt: now,
      })
      .where(eq(codeAgents.id, codeAgentId));
  }
  if (agentKey !== undefined) {
    changed.push("agentKey");
    if (agentKey === null) {
      await db.delete(codeAgentLinks).where(eq(codeAgentLinks.codeAgentId, codeAgentId));
    } else {
      const values = {
        agentKey,
        source: "manual" as const,
        confidence: 1,
        reasons: [],
        subAgents: [],
        decidedAt: now,
      };
      await db
        .insert(codeAgentLinks)
        .values({ codeAgentId, projectId, ...values })
        .onConflictDoUpdate({ target: codeAgentLinks.codeAgentId, set: values });
      // A chosen link explains itself: the scoring's "why not" no longer applies.
      await db
        .delete(codeAgentLinkConflicts)
        .where(eq(codeAgentLinkConflicts.codeAgentId, codeAgentId));
    }
  }
  return { changed };
}

export type RedetectDeps = {
  linked(projectId: string, repositoryId: number): Promise<boolean>;
  enqueue(input: { projectId: string; repositoryId: number }): Promise<{ id: string }>;
};

/** Queues a new detection at the head of the default branch. Null when the project does not link it. */
export async function redetectRepository(
  projectId: string,
  repositoryId: number,
  deps: RedetectDeps = defaultRedetectDeps(),
): Promise<{ jobId: string } | null> {
  if (!(await deps.linked(projectId, repositoryId))) return null;
  const { id } = await deps.enqueue({ projectId, repositoryId });
  return { jobId: id };
}

function defaultRedetectDeps(db: Db = getDb()): RedetectDeps {
  return {
    async linked(projectId, repositoryId) {
      const rows = await db
        .select({ id: projectRepositories.repositoryId })
        .from(projectRepositories)
        .where(
          and(
            eq(projectRepositories.projectId, projectId),
            eq(projectRepositories.repositoryId, repositoryId),
          ),
        );
      return rows.length > 0;
    },
    enqueue: (input) => queueDetection(input),
  };
}
