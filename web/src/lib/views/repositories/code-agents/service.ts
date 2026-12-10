import { and, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { REPOSITORY_DETECT_JOB } from "@/lib/jobs/kinds";
import { jobs } from "@/lib/jobs/schema";
import { getDb } from "@/lib/platform/db/client";
import { codeAgentLinks } from "../links/schema";
import type { LinkSource } from "../links/score";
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
  link: { agentKey: string; source: LinkSource; confidence: number } | null;
};

export type CodeAgentList = {
  agents: CodeAgentView[];
  /** The agent keys of the project's spans in the last 30 days, to choose a link from. */
  agentKeys: string[];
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
    );
  const since = new Date((options.now ?? new Date()).getTime() - KEY_WINDOW_MS);
  const keys = await db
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
    agents: rows.map(({ agent, repository, linkKey, linkSource, linkConfidence }) => ({
      id: agent.id,
      repositoryId: agent.repositoryId,
      repository,
      folder: agent.folder,
      language: agent.language,
      name: agent.name,
      entryPoint: agent.entryPoint,
      framework: agent.framework,
      model: agent.model,
      prompts: agent.prompts,
      tools: agent.tools,
      dockerfilePath: agent.dockerfilePath,
      configPath: agent.configPath,
      sandboxPath: agent.sandboxPath,
      imageSource: agent.imageSource,
      status: agent.status,
      detectedAtSha: agent.detectedAtSha,
      detectedAt: agent.detectedAt.toISOString(),
      manualFields: Object.keys(agent.manual),
      link:
        linkKey && linkSource && linkConfidence !== null
          ? { agentKey: linkKey, source: linkSource, confidence: linkConfidence }
          : null,
    })),
    agentKeys: keys.map((row) => row.agentKey).sort(),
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
      const values = { agentKey, source: "manual" as const, confidence: 1, decidedAt: now };
      await db
        .insert(codeAgentLinks)
        .values({ codeAgentId, projectId, ...values })
        .onConflictDoUpdate({ target: codeAgentLinks.codeAgentId, set: values });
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
