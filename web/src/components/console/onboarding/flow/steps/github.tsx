import { githubPanel } from "@/lib/console/onboarding/flow/panels";
import { flowHref, flowStepHref } from "@/lib/console/onboarding/flow/walk";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { projectSettingsRoot } from "@/lib/console/settings/tabs";
import { REPOSITORY_DETECT_JOB } from "@/lib/jobs/kinds";
import { findInFlightJob } from "@/lib/jobs/queries";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import {
  installLink,
  listCodeAgents,
  listProjectRepositories,
  repositoriesEnabledForProject,
  repositoryLinkDeps,
} from "@/lib/views/repositories";
import { ConnectionMark, GitHubLogo } from "./brand-logos";
import { StepPanelFrame } from "./frame";
import { GitHubPanelView } from "./github-panel";
import type { StepPanelProps } from "./types";

/**
 * The github step of /onboarding: install the GitHub App and link a repository in place, with the
 * repositories feature's own install link and `linkRepositoryAction`, then the detection of the
 * code agents as it runs. Nothing with `githubRepositories` off (the flow hides the step too).
 */
export async function GitHubStepPanel({ project, step }: StepPanelProps) {
  const scope = await findProjectScope(project.id);
  if (!scope || !(await repositoriesEnabledForProject(scope.project.id).catch(() => false))) {
    return null;
  }
  const projectId = scope.project.id;
  const [repositories, { agents }, job, restricted, installUrl] = await Promise.all([
    listProjectRepositories(projectId, repositoryLinkDeps()),
    listCodeAgents(projectId),
    findInFlightJob(projectId, REPOSITORY_DETECT_JOB),
    isRestrictedBySupportSession(),
    installLink({
      projectId,
      userId: scope.user.id,
      returnTo: flowStepHref(projectId, "github"),
    }),
  ]);
  const view = githubPanel({
    isAdmin: scope.role === "admin",
    appReady: installUrl !== null,
    installations: repositories.installations.length,
    linked: repositories.linked,
    available: repositories.available,
    agents,
    detecting: job !== null,
  });
  return (
    <StepPanelFrame
      step={step}
      description="Link your agent's repository so Ratel finds the agents in it."
      mark={
        <ConnectionMark>
          <GitHubLogo className="size-5 text-fg" />
        </ConnectionMark>
      }
    >
      <GitHubPanelView
        projectId={projectId}
        organizationName={scope.organization.name}
        view={view}
        installUrl={installUrl}
        repositoriesHref={`${projectSettingsRoot(projectId)}/repositories`}
        restricted={restricted}
        nextHref={flowHref(projectId)}
        account={
          repositories.installations[0]
            ? {
                login: repositories.installations[0].account,
                kind: repositories.installations[0].accountType,
              }
            : null
        }
      />
    </StepPanelFrame>
  );
}
