import { z } from "zod";
import { revokeInstallation, unlinkInstallationRepositories } from "../store";
import type { WebhookHandler } from "./types";

/** What the installation handlers change. */
export type InstallationHandlerDeps = {
  revokeInstallation(installationId: number): Promise<Unlinked[]>;
  unlinkInstallationRepositories(
    installationId: number,
    repositoryIds: readonly number[],
  ): Promise<Unlinked[]>;
};

type Unlinked = { projectId: string; repositoryId: number };

const defaultDeps: InstallationHandlerDeps = {
  revokeInstallation: (installationId) => revokeInstallation(installationId),
  unlinkInstallationRepositories: (installationId, repositoryIds) =>
    unlinkInstallationRepositories(installationId, repositoryIds),
};

const repository = z.object({ id: z.number() });

const installationPayload = z.object({
  action: z.string(),
  installation: z.object({ id: z.number() }),
  repositories: z.array(repository).optional(),
});

const installationRepositoriesPayload = z.object({
  action: z.string(),
  installation: z.object({ id: z.number() }),
  repositories_removed: z.array(repository).default([]),
});

/** The `installation` actions after which Ratel can no longer read the repositories. */
const GONE = new Set(["deleted", "suspend"]);

/**
 * `installation` (deleted, suspend) and `installation_repositories` (removed): the customer took
 * the App's access away, so the links made through it go, in every project. Deleted or
 * suspended, the installation is no longer granted to any project either. Commits stay. Both run
 * whatever the flag and the payload's repository list: removing access is never skipped.
 */
export function installationHandler(deps: InstallationHandlerDeps = defaultDeps): WebhookHandler {
  return {
    events: ["installation", "installation_repositories"],
    parse(event, payload) {
      if (event === "installation") {
        const parsed = installationPayload.safeParse(payload);
        if (!parsed.success) return { ignored: "unreadable payload" };
        const { action, installation, repositories = [] } = parsed.data;
        if (!GONE.has(action)) return { ignored: `installation ${action}` };
        return {
          repositoryIds: repositories.map(({ id }) => id),
          always: true,
          handle: async () => ({ unlinked: await deps.revokeInstallation(installation.id) }),
        };
      }
      const parsed = installationRepositoriesPayload.safeParse(payload);
      if (!parsed.success) return { ignored: "unreadable payload" };
      const { action, installation, repositories_removed } = parsed.data;
      if (action !== "removed") return { ignored: `installation_repositories ${action}` };
      const repositoryIds = repositories_removed.map(({ id }) => id);
      return {
        repositoryIds,
        always: true,
        handle: async () => ({
          unlinked: await deps.unlinkInstallationRepositories(installation.id, repositoryIds),
        }),
      };
    },
  };
}
