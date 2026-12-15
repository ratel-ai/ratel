"use server";

import { composition } from "@/lib/composition";
import {
  createFirstProject,
  type CreateProjectState as FirstProjectState,
  SUPPORT_SESSION_RESTRICTED_MESSAGE,
} from "@/lib/console/onboarding/create-first-project";
import { onboardingFlowEnabled } from "@/lib/console/onboarding/flow/gate";
import { sandboxVersionStatuses } from "@/lib/console/onboarding/flow/queries";
import { skipOnboardingStep } from "@/lib/console/onboarding/flow/skip";
import { stepEventProperties } from "@/lib/console/onboarding/flow/step-events";
import { type StepFact, sandboxFact } from "@/lib/console/onboarding/flow/steps";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { apiKeyCreationRefusal } from "@/lib/platform/api-key-creation";
import { keepApiKeySecret } from "@/lib/platform/api-key-secrets";
import { generateApiKey } from "@/lib/platform/api-keys";
import { isDbConfigured } from "@/lib/platform/db/client";
import { checkQuota } from "@/lib/platform/entitlements";
import {
  createApiKey,
  createProject,
  listProjectsForOrganization,
} from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";
import { supportSessionActingAs } from "@/lib/platform/support-session";
import { trackProductEvent } from "@/lib/platform/telemetry";
import { sandboxesEnabledForProject } from "@/lib/views/sandboxes/gate";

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
  return createFirstProject(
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
      // The naming step asks for the workspace's name only on the onboarding flow: a posted name
      // is ignored where the switch is off.
      ...(renameWorkspace
        ? {
            renameWorkspace: async (input) =>
              (await onboardingFlowEnabled({
                organizationId: input.organizationId,
                actor: input.externalId,
              }))
                ? renameWorkspace(input)
                : { ok: true as const },
          }
        : {}),
    },
  );
}

export type SkipOnboardingStepState = { ok: true } | { ok: false; error: string };

/**
 * Skips an onboarding step of a project, or (skipped false) brings it back. Behind
 * `onboardingFlow`; the MCP tool `onboarding_skip_step` calls the same `skipOnboardingStep`.
 */
export async function skipOnboardingStepAction(
  projectId: string,
  step: string,
  skipped: boolean,
): Promise<SkipOnboardingStepState> {
  if (!isDbConfigured()) return { ok: false, error: "Database not connected." };
  const scope = typeof projectId === "string" ? await findProjectScope(projectId) : null;
  if (!scope) return { ok: false, error: "Project not found." };
  if (await supportSessionActingAs()) {
    return { ok: false, error: SUPPORT_SESSION_RESTRICTED_MESSAGE };
  }
  const ctx = await getSessionContext();
  const on = await onboardingFlowEnabled({
    organizationId: scope.project.organizationId,
    projectId: scope.project.id,
    ...(ctx ? { actor: ctx.user.externalId } : {}),
  });
  if (!on) return { ok: false, error: "Project not found." };
  const result = await skipOnboardingStep(scope.project.id, step, skipped !== false);
  if (result.ok && skipped !== false && ctx) {
    const properties = stepEventProperties({
      step,
      state: "skipped",
      projectCreatedAt: scope.project.createdAt ?? null,
      now: new Date(),
    });
    if (properties) {
      await trackProductEvent(
        "onboarding_step_skipped",
        {
          externalId: ctx.user.externalId,
          orgId: scope.project.organizationId,
          projectId: scope.project.id,
        },
        { step: properties.step, project_age_s: properties.project_age_s },
      );
    }
  }
  return result;
}

/**
 * A step of the flow shown in a state: the flow's funnel event (`step-events.ts`). The page sends
 * it once per tab for each step and state. Best-effort: it answers nothing and never fails the
 * page. Behind `onboardingFlow`, for a member of the project only.
 */
export async function trackOnboardingStepAction(
  projectId: string,
  step: string,
  state: string,
): Promise<void> {
  if (!isDbConfigured()) return;
  const scope = typeof projectId === "string" ? await findProjectScope(projectId) : null;
  const ctx = scope ? await getSessionContext() : null;
  if (!scope || !ctx) return;
  // An operator's look at a customer's flow is not the customer's funnel.
  if (await supportSessionActingAs()) return;
  const on = await onboardingFlowEnabled({
    organizationId: scope.project.organizationId,
    projectId: scope.project.id,
    actor: ctx.user.externalId,
  });
  if (!on) return;
  const properties = stepEventProperties({
    step,
    state,
    projectCreatedAt: scope.project.createdAt ?? null,
    now: new Date(),
  });
  if (!properties) return;
  await trackProductEvent(
    "onboarding_step_viewed",
    {
      externalId: ctx.user.externalId,
      orgId: scope.project.organizationId,
      projectId: scope.project.id,
    },
    properties,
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
  const ctx = await getSessionContext();
  const [flow, sandboxes] = await Promise.all([
    onboardingFlowEnabled({
      organizationId: scope.project.organizationId,
      projectId: scope.project.id,
      ...(ctx ? { actor: ctx.user.externalId } : {}),
    }),
    sandboxesEnabledForProject(scope.project.id),
  ]);
  if (!flow || !sandboxes) return { fact: null };
  try {
    return { fact: sandboxFact(await sandboxVersionStatuses(scope.project.id)) };
  } catch {
    return { fact: null };
  }
}
