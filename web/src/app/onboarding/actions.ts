"use server";

import { composition } from "@/lib/composition";
import {
  createFirstProject,
  type CreateProjectState as FirstProjectState,
  SUPPORT_SESSION_RESTRICTED_MESSAGE,
} from "@/lib/console/onboarding/create-first-project";
import { onboardingDraftScope } from "@/lib/console/onboarding/flow/draft-scope";
import { onboardingFlowEnabled } from "@/lib/console/onboarding/flow/gate";
import { sandboxVersionStatuses } from "@/lib/console/onboarding/flow/queries";
import { skipOnboardingStep } from "@/lib/console/onboarding/flow/skip";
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
import { reportServerException, trackProductEvent } from "@/lib/platform/telemetry";
import { type AlertDraftResult, draftAlert } from "@/lib/views/alerts/draft-actions";
import { type DraftResult, draftWidgets } from "@/lib/views/ask/draft";
import { ASK_MAX_WORDS } from "@/lib/views/ask/limits";
import { sandboxesEnabledForProject } from "@/lib/views/sandboxes/gate";
import { draftScorer, type ScorerDraftResult } from "@/lib/views/scorers/draft-actions";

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
  return skipOnboardingStep(scope.project.id, step, skipped !== false);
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

export type StarterDraftsResult = {
  scorer: ScorerDraftResult;
  alert: AlertDraftResult;
  dashboard: DraftResult;
};

const NO_STARTER = { status: "invalid", message: "No draft." } as const;

/**
 * The starter setup of a new project from its description: a scorer, an alert and a dashboard,
 * drafted on the server at the same time, in one action (the browser sends its Server Actions one
 * at a time, so three would hold up every later click of the flow). Each is a draft only, under
 * the limits of Ask in words; nothing is saved. An agent asks for the same with `draft_scorer`,
 * `draft_alert` and `draft_widgets`.
 */
export async function draftStartersAction(
  projectId: string,
  description: string,
): Promise<StarterDraftsResult | null> {
  const scope = await onboardingDraftScope(projectId);
  if (typeof scope === "string") return null;
  const words = String(description ?? "").trim();
  const subject = {
    projectId: scope.project.id,
    actor: scope.user.externalId,
    surface: "console" as const,
  };
  const dashboardWords = `A dashboard to watch this agent: ${words}`;
  const settled = await Promise.allSettled([
    draftScorer({ ...subject, words }),
    draftAlert({ ...subject, words }),
    draftWidgets({
      ...subject,
      target: "dashboard",
      dashboardId: null,
      // The prefix only when it fits the limit of Ask in words.
      words: dashboardWords.length <= ASK_MAX_WORDS ? dashboardWords : words,
    }),
  ]);
  for (const result of settled) {
    if (result.status === "rejected")
      reportServerException(result.reason, "system:onboarding", { operation: "starter_drafts" });
  }
  const [scorer, alert, dashboard] = settled;
  return {
    scorer: scorer.status === "fulfilled" ? scorer.value : NO_STARTER,
    alert: alert.status === "fulfilled" ? alert.value : NO_STARTER,
    dashboard: dashboard.status === "fulfilled" ? dashboard.value : NO_STARTER,
  };
}
