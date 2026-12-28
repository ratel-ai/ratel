import { Page, PageBody } from "@ratel/design-system/page-header";
import { TextPlaceholder } from "@ratel/design-system/states";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { cache, Suspense } from "react";
import { AgentStep } from "@/components/console/sandboxes/create/AgentStep";
import { BuildStep } from "@/components/console/sandboxes/create/BuildStep";
import { RepositoryStep } from "@/components/console/sandboxes/create/RepositoryStep";
import { SandboxStep } from "@/components/console/sandboxes/create/SandboxStep";
import { SandboxBuildSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { FeatureOffNotice } from "@/components/console/shell/FeatureOff";
import { sandboxesCrumbs } from "@/lib/console/crumbs";
import {
  parseChoices,
  parseStep,
  reachableStep,
  type WizardChoices,
  type WizardStep,
  wizardHref,
  wizardTrail,
} from "@/lib/console/sandboxes/create-wizard";
import { sandboxEntryWords } from "@/lib/console/sandboxes/entry-words";
import { findProjectScope, requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { showsTurnOnState } from "@/lib/platform/experimental-features";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import {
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

/** The offer for a project of the reader; "none" for any other project. */
async function readerOffer(projectId: string) {
  const scope = await findProjectScope(projectId);
  return scope ? simulatedOffer(scope.project.id) : "none";
}

/** The wizard's title, once per request: it follows the project's builder. */
const wizardTitle = cache(async (projectId: string) => {
  const offer = await readerOffer(projectId).catch(() => "none" as const);
  return sandboxEntryWords(offer !== "none").wizardTitle;
});

/** The title follows the project's builder: without one no page offers a simulated agent. */
export async function generateMetadata({ params }: { params: Promise<{ projectId: string }> }) {
  return { title: `${await wizardTitle((await params).projectId)} · Sandboxes` };
}

type CreateSimulatedAgentPageProps = {
  params: Promise<{ projectId: string; step: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * The wizard that adds an agent from GitHub: Repository, Agent, Sandbox,
 * Build. Its words follow the edition's builder (`sandboxEntryWords`). The step is in the path and the choices in the query; a step whose earlier choice is
 * missing redirects to that step.
 *
 * Synchronous: the header (the crumb to Sandboxes at once, the title that follows the builder in a
 * small Suspense) and the step in its own, so a click shows the header before any read.
 */
export default function CreateSimulatedAgentPage({
  params,
  searchParams,
}: CreateSimulatedAgentPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={sandboxesCrumbs()}
        title={
          <Suspense fallback={<TextPlaceholder className="w-56" />}>
            {params.then(({ projectId }) => wizardTitle(projectId))}
          </Suspense>
        }
      />
      <Suspense fallback={<SandboxBuildSkeleton />}>
        {Promise.all([params, searchParams]).then(([{ projectId, step }, search]) => (
          <WizardStepBody projectId={projectId} segment={step} search={search} />
        ))}
      </Suspense>
    </Page>
  );
}

async function WizardStepBody({
  projectId,
  segment,
  search,
}: {
  projectId: string;
  segment: string;
  search: Record<string, string | string[] | undefined>;
}) {
  const step = parseStep(segment);
  if (!step) notFound();
  // The gate layout's notFound() streams after the shell while this page renders beside it, so
  // the page checks the gate itself before it loads anything.
  if (!(await sandboxesEnabledForProject(projectId).catch(() => false))) {
    if (!showsTurnOnState("evals")) notFound();
    return (
      <PageBody>
        <FeatureOffNotice flag="evals" />
      </PageBody>
    );
  }
  if (!(await dbConfigured())) {
    return (
      <PageBody>
        <DatabaseUnavailableNotice>
          Sandboxes become available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  }
  const choices = parseChoices(search);
  const reachable = reachableStep(step, choices);
  if (reachable !== step) redirect(wizardHref(projectId, reachable, choices));

  const scope = await requireProjectScope(projectId);
  const id = scope.project.id;
  const [repositories, status, restricted] = await Promise.all([
    listProjectRepositories(id, repositoryLinkDeps()),
    loadSetupStatus(id),
    isRestrictedBySupportSession(),
  ]);
  // Without a GitHub connection the Repository step connects GitHub and comes back to it.
  const connected = repositories.installations.length > 0 || repositories.linked.length > 0;
  if (!connected && step !== "repository") redirect(wizardHref(id, "repository"));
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
                returnTo: wizardHref(id, "repository"),
              })
        }
        canWrite={canWrite}
        repositories={[
          ...repositories.linked.map((r) => ({ ...r, linked: true })),
          ...repositories.available.map((r) => ({ ...r, linked: false })),
        ]}
      />
    );
  } else if (step === "agent") {
    if (!repository) return back("repository", {});
    body = (
      <AgentStep
        projectId={id}
        trail={trail}
        choices={choices}
        agents={repository.agents}
        canWrite={canWrite}
      />
    );
  } else if (step === "sandbox") {
    if (!repository || !agent) return back("agent", { repo: choices.repo });
    body = (
      <SandboxStep
        projectId={id}
        trail={trail}
        choices={choices}
        agent={agent}
        repository={repository}
        canWrite={canWrite}
        builderAvailable={builderAvailable}
        ratelCloud={offer === "consent" ? { disclosure: RATEL_CLOUD_SIMULATED_DISCLOSURE } : null}
      />
    );
  } else {
    if (!repository || !agent) return back("agent", { repo: choices.repo });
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
  return body;
}
