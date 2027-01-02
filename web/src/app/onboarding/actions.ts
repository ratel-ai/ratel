"use server";

import {
  changeAlertAction,
  changeDestinationAction,
} from "@/app/(console)/project/[projectId]/alerts/actions";
import { changeDashboardAction } from "@/app/(console)/project/[projectId]/dashboards/actions";
import { changeScorerAction } from "@/app/(console)/project/[projectId]/scorers/actions";
import { settleOnboardingTourAction } from "@/app/(console)/tour-actions";
import { alertTarget } from "@/lib/agents/cards/setup-watch";
import { composition } from "@/lib/composition";
import { projectRoot } from "@/lib/console/navigation";
import {
  createFirstProject,
  type CreateProjectState as FirstProjectState,
  SUPPORT_SESSION_RESTRICTED_MESSAGE,
} from "@/lib/console/onboarding/create-first-project";
import { dashboardChoices } from "@/lib/console/onboarding/flow/dashboard-choices";
import { sandboxVersionStatuses } from "@/lib/console/onboarding/flow/queries";
import { skipOnboardingSteps } from "@/lib/console/onboarding/flow/skip";
import { stepEventProperties } from "@/lib/console/onboarding/flow/step-events";
import { ONBOARDING_STEPS, type StepFact, sandboxFact } from "@/lib/console/onboarding/flow/steps";
import { skippableSteps } from "@/lib/console/onboarding/plan/setup";
import {
  startWatching,
  type WatchResult,
  type WatchSignal,
} from "@/lib/console/onboarding/plan/watch";
import { checkWelcomeFields, keepWelcomeFields } from "@/lib/console/onboarding/plan/welcome";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { CORE_ONBOARDING_STEPS } from "@/lib/contracts/onboarding-plan";
import { apiKeyCreationRefusal } from "@/lib/platform/api-key-creation";
import { keepApiKeySecret } from "@/lib/platform/api-key-secrets";
import { generateApiKey } from "@/lib/platform/api-keys";
import { getDb, isDbConfigured } from "@/lib/platform/db/client";
import { checkQuota } from "@/lib/platform/entitlements";
import { getOrganizationById } from "@/lib/platform/organizations";
import {
  createApiKey,
  createProject,
  listProjectsForOrganization,
} from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";
import { supportSessionActingAs } from "@/lib/platform/support-session";
import { trackProductEvent } from "@/lib/platform/telemetry";
import { listAlertRules } from "@/lib/views/alerts/store";
import { loadTemplateFacts, templateCards } from "@/lib/views/dashboards/templates/data";
import { installLink } from "@/lib/views/repositories";
import { sandboxesEnabledForProject } from "@/lib/views/sandboxes/gate";
import { listScorers } from "@/lib/views/scorers/store";

// A declaration, not `export type { … }`: the server-action transform keeps a bare re-export as a
// runtime binding, which fails at module evaluation.
export type CreateProjectState = FirstProjectState;

/**
 * Creates the project and its Default API key in one step. The refusals (a support session
 * through the session port, the plan's cap through the entitlements port, a stale session)
 * live in `createFirstProject`, which this wires to the real queries.
 */
export async function createProjectAction(
  _prev: CreateProjectState,
  formData: FormData,
): Promise<CreateProjectState> {
  const organizationId = String(formData.get("organizationId") ?? "").trim() || undefined;

  // The plaintext key comes back for the immediate client-side reveal (KeyReveal).
  // Do NOT add revalidatePath("/onboarding") / revalidate the root layout here:
  // re-rendering this route would re-run the onboarding page's project-cap guard
  // (now at the cap we just reached) and redirect away before the key is shown.
  // The core stores hash and prefix only; with an edition that keeps keys, the key can be
  // revealed again later on the edition's pages, and `keyRevealable` says so.
  // Present only when the naming step asked for it (the workspace's maker, its first project).
  const workspaceName = formData.get("workspaceName");
  const renameWorkspace = composition.workspaceName?.rename;
  const port = composition.onboardingPlan;
  let maker: Parameters<typeof keepWelcomeFields>[1] | null = null;
  const created = await createFirstProject(
    {
      name: String(formData.get("name") ?? ""),
      organizationId,
      ...(typeof workspaceName === "string" ? { workspaceName } : {}),
    },
    {
      dbConfigured: isDbConfigured,
      session: async () => (await getSessionContext()) ?? null,
      actingAs: () => supportSessionActingAs(),
      mayCreateProjects: async () => (await composition.session.mayCreateProjects?.()) ?? true,
      listProjects: (id) => listProjectsForOrganization(id),
      createProject: (input) => createProject(input),
      createApiKey: (input) => createApiKey(input),
      keyCreationRefusal: (id) => apiKeyCreationRefusal(id),
      generateApiKey,
      keepApiKeySecret,
      checkQuota,
      track: trackProductEvent,
      ...(renameWorkspace ? { renameWorkspace } : {}),
      checkWelcome: async ({ organization: { id }, externalId }) => {
        const organization = port ? await getOrganizationById(id) : null;
        if (!organization) return { ok: true };
        maker = { organization, externalId };
        return checkWelcomeFields(port, maker, formData);
      },
    },
  );
  if (created?.ok && maker) {
    await keepWelcomeFields(port, maker, formData, { id: created.id, name: created.name });
  }
  return created;
}

export type SkipOnboardingStepsState = { ok: true } | { ok: false; error: string };

/** A card of the setup as its page names it, for the product events. */
export type SetupCardPlace = { step: string; place: number | null; total: number | null };

/**
 * Skips the steps that a setup card settles, or (skipped false) brings them back. The MCP tool
 * `onboarding_skip_step` calls the same `skipOnboardingSteps`.
 */
export async function skipOnboardingStepsAction(
  projectId: string,
  steps: readonly string[],
  skipped: boolean,
  card?: SetupCardPlace,
): Promise<SkipOnboardingStepsState> {
  const access = await setupAccess(projectId);
  if (!access.ok) return access;
  const result = await skipOnboardingSteps(
    access.scope.project.id,
    Array.isArray(steps) ? steps : [],
    skipped !== false,
  );
  if (result.ok && skipped !== false) {
    await settleTour();
    await sendCardEvent("onboarding_step_skipped", access.scope, card);
  }
  return result;
}

/**
 * "Start watching": makes the chosen alerts and the scorer, each with the action of its own page
 * (`change_alert` and `change_scorer` over MCP). One that fails stops no other.
 */
export async function startWatchingAction(
  projectId: string,
  signals: readonly WatchSignal[],
  card?: SetupCardPlace,
): Promise<WatchResult> {
  const access = await setupAccess(projectId);
  if (!access.ok) return access;
  const { project } = access.scope;
  const result = await startWatching(signals, {
    existing: async () => {
      const [alerts, scorers] = await Promise.all([
        listAlertRules(project.id),
        listScorers(project.id),
      ]);
      const names = (rows: readonly { name: string }[]) => new Set(rows.map(({ name }) => name));
      return { alert: names(alerts), scorer: names(scorers) };
    },
    destinations: async () => {
      const target = await alertTarget(project).catch(() => null);
      if (!target) return { ids: [] };
      if (target.kind === "destinations") return { ids: target.ids };
      const added = await changeDestinationAction({
        projectId: project.id,
        action: "add_channel",
        channelId: target.channelId,
      });
      return added.ok ? { ids: [added.destinationId] } : { ids: [], problem: added.error };
    },
    createAlert: (draft) => changeAlertAction({ projectId: project.id, action: "create", draft }),
    createScorer: (draft) => changeScorerAction({ projectId: project.id, action: "create", draft }),
  });
  if (result.ok && result.made.length > 0) {
    await settleTour();
    await sendCardEvent("onboarding_step_action", access.scope, card);
  }
  return result;
}

/**
 * "Add dashboard" on the first run's card: the first template that the project's data fills, with
 * the dashboards page's own action (`change_dashboard` over MCP).
 */
export async function addSetupDashboardAction(
  projectId: string,
  card?: SetupCardPlace,
): Promise<{ ok: true; dashboardId: string; name: string } | { ok: false; error: string }> {
  const access = await setupAccess(projectId);
  if (!access.ok) return access;
  const { project } = access.scope;
  const choice = await loadTemplateFacts(project.id, getDb())
    .then((facts) => dashboardChoices(templateCards(facts))[0])
    .catch(() => undefined);
  if (!choice) return { ok: false, error: "Could not read the templates. Try again." };
  const made = await changeDashboardAction({
    projectId: project.id,
    action: "create-template",
    template: choice.id,
  });
  if (!made.ok) return { ok: false, error: made.error };
  await settleTour();
  await sendCardEvent("onboarding_step_action", access.scope, card);
  return { ok: true, dashboardId: made.dashboardId, name: choice.name };
}

/** The link of the GitHub App's install page, which comes back to the Overview; null without the App. */
export async function githubInstallAction(projectId: string): Promise<{ url: string | null }> {
  const access = await setupAccess(projectId);
  if (!access.ok) return { url: null };
  const { project, user } = access.scope;
  return {
    url: await installLink({
      projectId: project.id,
      userId: user.id,
      returnTo: projectRoot(project.id),
    }),
  };
}

/** A setup card whose action happens elsewhere (a copied prompt, GitHub's page) was used. */
export async function trackOnboardingActionAction(
  projectId: string,
  card: SetupCardPlace,
): Promise<void> {
  const access = await setupAccess(projectId);
  if (!access.ok) return;
  await settleTour();
  await sendCardEvent("onboarding_step_action", access.scope, card);
}

/**
 * A setup card shown in a state: the funnel's event (`step-events.ts`). The page sends it once per
 * tab for each card and state. Best-effort: it answers nothing and never fails the page. For a
 * member of the project only; an operator's look at a customer's setup is not the customer's.
 */
export async function trackOnboardingStepAction(
  projectId: string,
  card: SetupCardPlace,
  state: string,
): Promise<void> {
  const access = await setupAccess(projectId);
  if (!access.ok) return;
  const sent = await cardEvent(access.scope, card, state);
  if (sent) await trackProductEvent("onboarding_step_viewed", sent.actor, sent.properties);
}

/** Who uses a setup card knows their way: the tour does not open by itself for them later. */
async function settleTour(): Promise<void> {
  await settleOnboardingTourAction().catch(() => undefined);
}

type ProjectAccess = NonNullable<Awaited<ReturnType<typeof findProjectScope>>>;

/** Who may change the setup of a project: a member of it, outside a support session. */
async function setupAccess(
  projectId: unknown,
): Promise<{ ok: true; scope: ProjectAccess } | { ok: false; error: string }> {
  if (!isDbConfigured()) return { ok: false, error: "Database not connected." };
  const scope = typeof projectId === "string" ? await findProjectScope(projectId) : null;
  if (!scope) return { ok: false, error: "Project not found." };
  if (await supportSessionActingAs()) {
    return { ok: false, error: SUPPORT_SESSION_RESTRICTED_MESSAGE };
  }
  return { ok: true, scope };
}

async function sendCardEvent(
  event: "onboarding_step_skipped" | "onboarding_step_action",
  scope: ProjectAccess,
  card: SetupCardPlace | undefined,
): Promise<void> {
  const sent = card && (await cardEvent(scope, card, "todo"));
  if (!sent) return;
  const { state: _state, ...properties } = sent.properties;
  await trackProductEvent(event, sent.actor, properties);
}

async function cardEvent(scope: ProjectAccess, card: SetupCardPlace, state: unknown) {
  const properties = stepEventProperties({
    step: card?.step,
    state,
    known: [
      ...CORE_ONBOARDING_STEPS,
      ...ONBOARDING_STEPS,
      ...skippableSteps(composition.onboardingPlan),
    ],
    place: card?.place,
    total: card?.total,
    projectCreatedAt: scope.project.createdAt ?? null,
    now: new Date(),
  });
  return (
    properties && {
      properties,
      actor: {
        externalId: scope.user.externalId,
        orgId: scope.project.organizationId,
        projectId: scope.project.id,
      },
    }
  );
}

/**
 * What the sandbox step polls: whether a version of the project's sandbox is ready (done) or
 * building (running). A read only; the MCP tool `sandbox_list` reads the same versions.
 */
export async function sandboxStepFactAction(projectId: string): Promise<{ fact: StepFact | null }> {
  if (!isDbConfigured()) return { fact: null };
  const scope = typeof projectId === "string" ? await findProjectScope(projectId) : null;
  if (!scope) return { fact: null };
  if (!(await sandboxesEnabledForProject(scope.project.id))) return { fact: null };
  try {
    return { fact: sandboxFact(await sandboxVersionStatuses(scope.project.id)) };
  } catch {
    return { fact: null };
  }
}
