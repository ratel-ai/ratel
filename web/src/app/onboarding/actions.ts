"use server";

import { revalidatePath } from "next/cache";
import { composition } from "@/lib/composition";
import { projectRoot } from "@/lib/console/navigation";
import {
  createFirstProject,
  type CreateProjectState as FirstProjectState,
  SUPPORT_SESSION_RESTRICTED_MESSAGE,
} from "@/lib/console/onboarding/create-first-project";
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
      ...(renameWorkspace ? { renameWorkspace } : {}),
    },
  );
}

export type SkipOnboardingStepState = { ok: true } | { ok: false; error: string };

/**
 * Skips an onboarding step of a project, or (skipped false) brings it back. The MCP tool `onboarding_skip_step` calls the same `skipOnboardingStep`.
 * A list skips several steps in one request, as the Overview checklist's Dismiss does: the pages
 * are invalidated once.
 */
export async function skipOnboardingStepAction(
  projectId: string,
  step: string | readonly string[],
  skipped: boolean,
): Promise<SkipOnboardingStepState> {
  if (!isDbConfigured()) return { ok: false, error: "Database not connected." };
  const scope = typeof projectId === "string" ? await findProjectScope(projectId) : null;
  if (!scope) return { ok: false, error: "Project not found." };
  if (await supportSessionActingAs()) {
    return { ok: false, error: SUPPORT_SESSION_RESTRICTED_MESSAGE };
  }
  const ctx = await getSessionContext();
  const result = await skipOnboardingStep(scope.project.id, step, skipped !== false);
  if (result.ok) {
    // The flow (each step is `?step=` on it) and the Overview's checklist show the step as
    // skipped, or as one to do again. Literal pathnames: they are the pages' own tags.
    revalidatePath(`/onboarding/${scope.project.id}`);
    revalidatePath(projectRoot(scope.project.id));
  }
  if (!result.ok || skipped === false || !ctx) return result;
  for (const id of typeof step === "string" ? [step] : step) {
    const properties = stepEventProperties({
      step: id,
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
 * page. For a member of the project only.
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
  if (!(await sandboxesEnabledForProject(scope.project.id))) return { fact: null };
  try {
    return { fact: sandboxFact(await sandboxVersionStatuses(scope.project.id)) };
  } catch {
    return { fact: null };
  }
}
