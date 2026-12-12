import { getDb } from "@/lib/platform/db/client";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { publicBaseUrl } from "@/lib/platform/public-url";
import { trackServerEvent } from "@/lib/platform/telemetry";
import { experimentDeps } from "@/lib/views/evals/experiment-deps";
import { getSandboxVersion } from "@/lib/views/sandboxes";
import { contentOptIn } from "@/lib/views/session-replay/runs";
import { repositoriesEnabledForProject } from "../gate";
import { configuredGitHubApp } from "../github/app";
import { engineClassifier } from "../selection/classify";
import { sourceBuildFacts } from "../source-build/adapters/drizzle";
import { listRepositoryLinks } from "../store";
import type { BeforeAfterDeps, VersionFacts } from "./check";
import type { DrainDeps } from "./drain";
import { compareRun, evalRuns, evalTargets } from "./evals";
import { type PostDeps, postComment } from "./post";
import { agentFacts, checkStore, commitFacts, queueBeforeAfter } from "./store";

/** The before/after on the database, the eval core and the deployment's GitHub App. */
export function beforeAfterDeps(): BeforeAfterDeps {
  const db = getDb();
  const experiments = experimentDeps();
  return {
    enabled: (projectId) => repositoriesEnabledForProject(projectId),
    link: linkOf,
    app: configuredGitHubApp(),
    checks: checkStore(db),
    commits: commitFacts(db),
    versions: { get: versionFacts },
    evals: { targets: (projectId) => evalTargets(projectId, experiments) },
    agents: agentFacts(db),
    classify: engineClassifier(),
    runs: evalRuns(experiments, {
      organizationOf: async (projectId) =>
        (await getOrganizationByProjectId(projectId))?.id ?? null,
      mayCopyContent: (projectId) => contentOptIn(projectId),
    }),
    post: (checkId) => postComment(checkId, postDeps()),
    sourceBuild: sourceBuildFacts(db),
    now: () => new Date(),
  };
}

/** The PR comment's side: the App, the comparisons, the app's public origin. */
export function postDeps(): PostDeps {
  return {
    app: configuredGitHubApp(),
    link: linkOf,
    checks: checkStore(getDb()),
    compare: compareRun(experimentDeps()),
    links: { origin: publicBaseUrl() },
    track: ({ projectId, state, created }) =>
      trackServerEvent(
        "feature.repositories.before_after_posted",
        { projectId },
        { object_action: "before_after_posted", state, created },
      ),
  };
}

async function linkOf(projectId: string, repositoryId: number) {
  return (
    (await listRepositoryLinks(projectId)).find((l) => l.repositoryId === repositoryId) ?? null
  );
}

/** The drain step's side of the same. */
export function checkDrainDeps(): DrainDeps {
  const db = getDb();
  const experiments = experimentDeps();
  const commits = commitFacts(db);
  return {
    checks: checkStore(db),
    runs: evalRuns(experiments, {
      organizationOf: async () => null,
      mayCopyContent: async () => false,
    }),
    headVersion: async (check) => {
      const head = await commits.find(check.projectId, check.repositoryId, check.headSha);
      return head?.sandboxVersionId ? versionFacts(check.projectId, head.sandboxVersionId) : null;
    },
    queue: (check) => queueBeforeAfter(check, db, { replace: false }),
    post: (checkId) => postComment(checkId, postDeps()),
    enabled: (projectId) => repositoriesEnabledForProject(projectId),
    now: () => new Date(),
  };
}

async function versionFacts(projectId: string, versionId: string): Promise<VersionFacts | null> {
  const version = await getSandboxVersion(projectId, versionId);
  return version
    ? { id: version.id, status: version.status, tools: version.tools.map((t) => t.name) }
    : null;
}
