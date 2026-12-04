import { z } from "zod";
import { setDefaultBranch } from "../store";
import type { WebhookHandler } from "./types";

/** What the default-branch handler changes. */
export type DefaultBranchHandlerDeps = {
  setDefaultBranch(
    repositoryId: number,
    branch: string,
  ): Promise<Array<{ projectId: string; repositoryId: number }>>;
};

const defaultDeps: DefaultBranchHandlerDeps = {
  setDefaultBranch: (repositoryId, branch) => setDefaultBranch(repositoryId, branch),
};

const repositoryPayload = z.object({
  action: z.string(),
  changes: z.object({ default_branch: z.object({ from: z.string() }).optional() }).optional(),
  repository: z.object({ id: z.number(), default_branch: z.string() }),
});

/**
 * `repository` (`edited`, with `changes.default_branch`): the repository's default branch changed
 * on GitHub, so every link to it builds and watches the new one. It runs whatever the flag, so a
 * project that turns the flag on later finds the branch GitHub has. A repository nobody links
 * changes nothing; a redelivery changes nothing either.
 */
export function defaultBranchHandler(deps: DefaultBranchHandlerDeps = defaultDeps): WebhookHandler {
  return {
    events: ["repository"],
    parse(_event, payload) {
      const parsed = repositoryPayload.safeParse(payload);
      if (!parsed.success) return { ignored: "unreadable payload" };
      const { action, changes, repository } = parsed.data;
      if (action !== "edited") return { ignored: `repository ${action}` };
      if (!changes?.default_branch) {
        return { ignored: "repository edited without a default-branch change" };
      }
      return {
        repositoryIds: [repository.id],
        always: true,
        handle: async () => ({
          defaultBranch: {
            repositoryId: repository.id,
            branch: repository.default_branch,
            updated: await deps.setDefaultBranch(repository.id, repository.default_branch),
          },
        }),
      };
    },
  };
}
