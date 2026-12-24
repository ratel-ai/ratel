import { buttonVariants } from "@ratel/design-system/button-variants";
import { Page, PageHeader } from "@ratel/design-system/page-header";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { Suspense } from "react";
import { BuildStep } from "@/components/console/sandboxes/create/BuildStep";
import { RepositoryStep } from "@/components/console/sandboxes/create/RepositoryStep";
import { SandboxStep } from "@/components/console/sandboxes/create/SandboxStep";
import { TargetStep } from "@/components/console/sandboxes/create/TargetStep";
import { PushImageDialog } from "@/components/console/sandboxes/NewSandboxDialog";
import { SandboxBuildSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { FeatureOff } from "@/components/console/shell/FeatureOff";
import { getConfig } from "@/config";
import {
  parseChoices,
  parseStep,
  reachableStep,
  type WizardChoices,
  type WizardGoal,
  type WizardStep,
  wizardHref,
  wizardTrail,
} from "@/lib/console/sandboxes/create-wizard";
import { TARGET_STEP_WORDS } from "@/lib/console/sandboxes/entry-words";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { showsTurnOnState } from "@/lib/platform/experimental-features";
import { publicBaseUrl } from "@/lib/platform/public-url";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { loadEvalTargets } from "@/lib/views/eval-targets/load";
import { evalsHref, newSandboxEvalHref } from "@/lib/views/evals/paths";
import {
  gitHubAppReady,
  installLink,
  listProjectRepositories,
  loadSetupStatus,
  RATEL_CLOUD_SIMULATED_DISCLOSURE,
  repositoryLinkDeps,
  simulatedOffer,
  slackNotifyOptions,
} from "@/lib/views/repositories";
import { sandboxesEnabledForProject } from "@/lib/views/sandboxes/gate";
import { sandboxesHref } from "@/lib/views/sandboxes/paths";
import { setupPromptFor } from "@/lib/views/sandboxes/setup-prompt";

export const metadata = { title: "New sandbox or eval" };

type CreateSimulatedAgentPageProps = {
  params: Promise<{ projectId: string; step: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * The wizard of "New sandbox" and "New eval": the agents and the MCP servers that Ratel found, then
 * for an agent Sandbox and Build. A server has its own page. The step is in the path and the
 * choices in the query; a step whose earlier choice is missing redirects to that step.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function CreateSimulatedAgentPage(props: CreateSimulatedAgentPageProps) {
  return (
    <Suspense fallback={<SandboxBuildSkeleton />}>
      <CreateSimulatedAgentPageContent {...props} />
    </Suspense>
  );
}

async function CreateSimulatedAgentPageContent({
  params,
  searchParams,
}: CreateSimulatedAgentPageProps) {
  const [{ projectId, step: segment }, search] = await Promise.all([params, searchParams]);
  const step = parseStep(segment);
  if (!step) notFound();
  // The gate layout's notFound() streams after the shell while this page renders beside it, so
  // the page checks the gate itself before it loads anything.
  if (!(await sandboxesEnabledForProject(projectId).catch(() => false))) {
    if (!showsTurnOnState("evals")) notFound();
    return <FeatureOff flag="evals" />;
  }
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Sandboxes">
        Sandboxes become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const choices = parseChoices(search);
  const reachable = reachableStep(step, choices);
  if (reachable !== step) redirect(wizardHref(projectId, reachable, choices));

  const scope = await requireProjectScope(projectId);
  const id = scope.project.id;
  if (step === "agent") return targetPage(scope, choices, await isRestrictedBySupportSession());
  const [repositories, status, found, restricted] = await Promise.all([
    listProjectRepositories(id, repositoryLinkDeps()),
    loadSetupStatus(id),
    step === "repository" ? loadEvalTargets(id) : null,
    isRestrictedBySupportSession(),
  ]);
  // Without a GitHub connection the Repository step connects GitHub and comes back to it.
  const connected = repositories.installations.length > 0 || repositories.linked.length > 0;
  const canWrite = scope.role === "admin" && !restricted;
  const offer = await simulatedOffer(id);
  const builderAvailable = offer === "builder";
  const trail = wizardTrail(id, step, choices);
  const repository = status.repositories.find((r) => r.repositoryId === choices.repo);
  const agent = repository?.agents.find((a) => a.id === choices.agent);
  const back = (to: WizardStep, kept: Partial<WizardChoices>) => redirect(wizardHref(id, to, kept));

  let body: ReactNode;
  if (step === "repository") {
    body = (
      <RepositoryStep
        projectId={id}
        trail={trail}
        selected={choices.repo}
        manageUrl={await installLink({ projectId: id, userId: scope.user.id })}
        connectUrl={
          connected
            ? null
            : await installLink({
                projectId: id,
                userId: scope.user.id,
                returnTo: wizardHref(id, "repository", { goal: choices.goal }),
              })
        }
        canWrite={canWrite}
        goal={choices.goal}
        repositories={[
          // Those with results first, as the first step counts them.
          ...(found?.repositories ?? []).flatMap((one) => {
            const link = repositories.linked.find((r) => r.repositoryId === one.repositoryId);
            return link ? [{ ...link, found: one }] : [];
          }),
          ...repositories.available.map((r) => ({ ...r, found: null })),
        ]}
      />
    );
  } else if (step === "sandbox") {
    if (!repository || !agent) return back("agent", { goal: choices.goal });
    body = (
      <SandboxStep
        projectId={id}
        trail={trail}
        choices={choices}
        agent={
          agent.configPath === null
            ? { ...agent, setupPrompt: setupPromptFor(agent.folder || ".") }
            : agent
        }
        repository={repository}
        canWrite={canWrite}
        builderAvailable={builderAvailable}
        inCloud={getConfig().app.composition === "cloud"}
        ratelCloud={offer === "consent" ? { disclosure: RATEL_CLOUD_SIMULATED_DISCLOSURE } : null}
      />
    );
  } else {
    if (!repository || !agent) return back("agent", { goal: choices.goal });
    body = (
      <BuildStep
        projectId={id}
        trail={trail}
        choices={choices}
        agentName={agent.name}
        sandboxesHref={sandboxesHref(id)}
        builderAvailable={builderAvailable}
        defaultNotify={
          builderAvailable &&
          choices.path === "simulated" &&
          (await slackNotifyOptions(id, scope.user.externalId)).dm === "available"
            ? { kind: "dm" }
            : null
        }
        canWrite={canWrite}
      />
    );
  }
  return <WizardPage projectId={id} goal={choices.goal} body={body} />;
}

/** The first step asks GitHub nothing, so its answer does not wait for GitHub. */
async function targetPage(
  { project, role }: Awaited<ReturnType<typeof requireProjectScope>>,
  choices: WizardChoices,
  restricted: boolean,
): Promise<ReactNode> {
  const [{ targets, repositories }, githubReady] = await Promise.all([
    loadEvalTargets(project.id),
    gitHubAppReady(),
  ]);
  return (
    <WizardPage
      projectId={project.id}
      goal={choices.goal}
      body={
        <TargetStep
          projectId={project.id}
          trail={wizardTrail(project.id, "agent", choices)}
          choices={choices}
          targets={targets}
          repositories={repositories}
          githubReady={githubReady}
          canWrite={role === "admin" && !restricted}
          other={
            choices.goal === "eval" ? (
              <Link href={newSandboxEvalHref(project.id)} className={buttonVariants()}>
                {TARGET_STEP_WORDS.existingSandbox}
              </Link>
            ) : (
              <PushImageDialog
                projectId={project.id}
                projectName={project.name}
                ratelUrl={publicBaseUrl()}
              />
            )
          }
        />
      }
    />
  );
}

function WizardPage({
  projectId,
  goal,
  body,
}: {
  projectId: string;
  goal: WizardGoal;
  body: ReactNode;
}) {
  return (
    <Page>
      <PageHeader
        title={goal === "eval" ? "New eval" : "New sandbox"}
        crumbs={
          goal === "eval"
            ? [{ label: "Evals", href: evalsHref(projectId) }]
            : [{ label: "Sandboxes", href: sandboxesHref(projectId) }]
        }
      />
      {body}
    </Page>
  );
}
