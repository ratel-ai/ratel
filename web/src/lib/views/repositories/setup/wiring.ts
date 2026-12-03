import { MAX_API_KEYS_PER_PROJECT } from "@/lib/platform/api-key-actions";
import { apiKeyCreationRefusal } from "@/lib/platform/api-key-creation";
import { generateApiKey } from "@/lib/platform/api-keys";
import { getLogger } from "@/lib/platform/logger";
import { createApiKey, listApiKeysForProject } from "@/lib/platform/projects/queries";
import { startSandboxBuild } from "../builder/view";
import { sandboxBuilderAvailable } from "../builder/wiring";
import { configuredGitHubApp } from "../github/app";
import { startSourceBuild } from "../source-build/build";
import { sourceBuildDeps } from "../source-build/wiring";
import type { RepositorySetupDeps } from "./service";
import {
  revokeProjectKey,
  setCiKeyId,
  setSetupPullRequestUrl,
  setupCodeAgent,
  setupCodeAgents,
  setupHeldElsewhere,
  setupLink,
  storeImageSource,
  storeSandboxPath,
} from "./store";

const logger = getLogger("repositories/setup");

/**
 * The setup on the database and the deployment's GitHub App. The caller gives who acts: the
 * person's role in the project and whether a support session restricts the request.
 */
export function repositorySetupDeps(access: {
  organizationId: string;
  role: RepositorySetupDeps["role"];
  restricted: RepositorySetupDeps["restricted"];
}): RepositorySetupDeps {
  return {
    app: configuredGitHubApp(),
    role: access.role,
    restricted: access.restricted,
    link: (projectId, repositoryId) => setupLink(projectId, repositoryId),
    setupHeldElsewhere: (projectId, repositoryId) => setupHeldElsewhere(projectId, repositoryId),
    setCiKey: (projectId, repositoryId, keyId, expected) =>
      setCiKeyId(projectId, repositoryId, keyId, expected),
    setSetupPullRequest: (projectId, repositoryId, url, workflows) =>
      setSetupPullRequestUrl(projectId, repositoryId, url, workflows),
    keys: {
      refusal: async (projectId) => {
        const refusal = await apiKeyCreationRefusal(access.organizationId, projectId);
        if (refusal) return refusal;
        const live = await listApiKeysForProject(projectId);
        return live.length >= MAX_API_KEYS_PER_PROJECT
          ? `This project already has ${MAX_API_KEYS_PER_PROJECT} keys. Revoke one before you set up CI.`
          : null;
      },
      generate: () => generateApiKey("secret"),
      // Hash and prefix only: the CI key is never kept for a later reveal.
      insert: async (row) => {
        const created = await createApiKey({ ...row, expiresAt: null });
        return { id: created.id };
      },
      revoke: (projectId, keyId) => revokeProjectKey(projectId, keyId),
    },
    codeAgent: (projectId, codeAgentId) => setupCodeAgent(projectId, codeAgentId),
    codeAgents: (projectId, repositoryId) => setupCodeAgents(projectId, repositoryId),
    setSandboxPath: (projectId, codeAgentId, path) =>
      storeSandboxPath(projectId, codeAgentId, path),
    builderAvailable: sandboxBuilderAvailable,
    queueSimulatedBuild: async (projectId, codeAgentId) => {
      const started = await startSandboxBuild(projectId, codeAgentId);
      if (!started.ok) throw new Error(`The build did not start: ${started.reason}.`);
    },
    setImageSource: (projectId, codeAgentId, source) =>
      storeImageSource(projectId, codeAgentId, source),
    startSourceBuild: async (projectId, codeAgentId) => {
      const agent = await setupCodeAgent(projectId, codeAgentId);
      const link = agent ? await setupLink(projectId, agent.repositoryId) : null;
      const app = configuredGitHubApp();
      if (!agent || !link || !app || link.installationId === null) {
        throw new Error("The repository of the agent is not readable.");
      }
      const commitSha = await app.branchHead(
        { installationId: link.installationId, fullName: link.fullName },
        link.defaultBranch,
      );
      const { build } = await startSourceBuild(
        { projectId, codeAgentId, commitSha, trigger: "setup" },
        sourceBuildDeps(),
      );
      return { buildId: build.id };
    },
    log: (fields, message) => logger.info(fields, message),
  };
}
