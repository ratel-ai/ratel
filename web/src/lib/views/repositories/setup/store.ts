import { and, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { apiKeys } from "@/lib/platform/projects/schema";
import { codeAgents } from "../code-agents/schema";
import { projectGithubInstallations, projectRepositories } from "../schema";
import type { ImageSource } from "../source-build/image-source";
import type { CodeAgentForSetup, SandboxPath, SetupLink, SetupWorkflow } from "./service";

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update">;

/**
 * The setup's view of a linked repository: its installation, default branch, CI key id, and
 * whether the project's push grant of the installation still holds it.
 */
export async function setupLink(
  projectId: string,
  repositoryId: number,
  db: Db = getDb(),
): Promise<SetupLink | null> {
  const [row] = await db
    .select({
      projectId: projectRepositories.projectId,
      repositoryId: projectRepositories.repositoryId,
      fullName: projectRepositories.fullName,
      installationId: projectRepositories.installationId,
      defaultBranch: projectRepositories.defaultBranch,
      configPath: projectRepositories.configPath,
      ciApiKeyId: projectRepositories.ciApiKeyId,
      setupWorkflows: projectRepositories.setupWorkflows,
      granted: sql<boolean>`exists (
        select 1 from ${projectGithubInstallations}
        where ${projectGithubInstallations.projectId} = ${projectRepositories.projectId}
          and ${projectGithubInstallations.installationId} = ${projectRepositories.installationId}
          and ${projectGithubInstallations.pushAccess}
          and ${projectRepositories.repositoryId} = any(${projectGithubInstallations.repositoryIds})
      )`,
    })
    .from(projectRepositories)
    .where(
      and(
        eq(projectRepositories.projectId, projectId),
        eq(projectRepositories.repositoryId, repositoryId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Whether another project's link of the repository holds its CI setup: a CI key id (the Actions
 * secret) or a setup pull request. Reads no other project's data beyond that.
 */
export async function setupHeldElsewhere(
  projectId: string,
  repositoryId: number,
  db: Db = getDb(),
): Promise<boolean> {
  const [row] = await db
    .select({ projectId: projectRepositories.projectId })
    .from(projectRepositories)
    .where(
      and(
        eq(projectRepositories.repositoryId, repositoryId),
        ne(projectRepositories.projectId, projectId),
        or(
          isNotNull(projectRepositories.ciApiKeyId),
          isNotNull(projectRepositories.setupPullRequestUrl),
        ),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Moves the CI key id of a link from `expected` to `keyId` (compare and set). False when the
 * link holds another id: a second setup changed it since the caller read it.
 */
export async function setCiKeyId(
  projectId: string,
  repositoryId: number,
  keyId: string | null,
  expected: string | null,
  db: Db = getDb(),
): Promise<boolean> {
  const moved = await db
    .update(projectRepositories)
    .set({ ciApiKeyId: keyId })
    .where(
      and(
        eq(projectRepositories.projectId, projectId),
        eq(projectRepositories.repositoryId, repositoryId),
        sql`${projectRepositories.ciApiKeyId} is not distinct from ${expected}`,
      ),
    )
    .returning({ repositoryId: projectRepositories.repositoryId });
  return moved.length > 0;
}

/** Stores the address of the setup pull request and the workflows that it writes. */
export async function setSetupPullRequestUrl(
  projectId: string,
  repositoryId: number,
  url: string,
  workflows: SetupWorkflow[],
  db: Db = getDb(),
): Promise<void> {
  await db
    .update(projectRepositories)
    .set({ setupPullRequestUrl: url, setupWorkflows: workflows })
    .where(
      and(
        eq(projectRepositories.projectId, projectId),
        eq(projectRepositories.repositoryId, repositoryId),
      ),
    );
}

/** Revokes one key of the project. A key of another project, or a revoked key, is left as it is. */
export async function revokeProjectKey(
  projectId: string,
  keyId: string,
  db: Db = getDb(),
): Promise<void> {
  await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, keyId), eq(apiKeys.projectId, projectId), isNull(apiKeys.revokedAt)));
}

const agentColumns = {
  id: codeAgents.id,
  repositoryId: codeAgents.repositoryId,
  folder: codeAgents.folder,
  name: codeAgents.name,
  configPath: codeAgents.configPath,
  dockerfilePath: codeAgents.dockerfilePath,
  sandboxPath: codeAgents.sandboxPath,
  imageSource: codeAgents.imageSource,
  status: codeAgents.status,
};

export async function setupCodeAgent(
  projectId: string,
  codeAgentId: string,
  db: Db = getDb(),
): Promise<CodeAgentForSetup | null> {
  if (!UUID.test(codeAgentId)) return null;
  const [row] = await db
    .select(agentColumns)
    .from(codeAgents)
    .where(and(eq(codeAgents.id, codeAgentId), eq(codeAgents.projectId, projectId)))
    .limit(1);
  return row ?? null;
}

export async function setupCodeAgents(
  projectId: string,
  repositoryId: number,
  db: Db = getDb(),
): Promise<CodeAgentForSetup[]> {
  return db
    .select(agentColumns)
    .from(codeAgents)
    .where(and(eq(codeAgents.projectId, projectId), eq(codeAgents.repositoryId, repositoryId)));
}

export async function storeSandboxPath(
  projectId: string,
  codeAgentId: string,
  path: SandboxPath,
  db: Db = getDb(),
): Promise<void> {
  await db
    .update(codeAgents)
    .set({ sandboxPath: path })
    .where(and(eq(codeAgents.id, codeAgentId), eq(codeAgents.projectId, projectId)));
}

/** Stores where the image of an agent comes from, on the `image` path. */
export async function storeImageSource(
  projectId: string,
  codeAgentId: string,
  source: ImageSource,
  db: Db = getDb(),
): Promise<void> {
  await db
    .update(codeAgents)
    .set({ sandboxPath: "image", imageSource: source })
    .where(and(eq(codeAgents.id, codeAgentId), eq(codeAgents.projectId, projectId)));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
