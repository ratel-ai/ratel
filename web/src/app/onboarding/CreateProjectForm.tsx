"use client";
import { Button } from "@ratel/design-system/button";
import { Input } from "@ratel/design-system/input";
import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";
import { type CreateProjectState, createProjectAction } from "@/app/onboarding/actions";
import { OnboardingFlowView } from "@/components/console/onboarding/flow/OnboardingFlowView";
import { OnboardingCard } from "@/components/console/onboarding/OnboardingCard";
import { STEP_GUIDANCE } from "@/lib/console/onboarding/flow/guidance";
import { flowHref } from "@/lib/console/onboarding/flow/walk";
import { freshKeys } from "@/lib/console/onboarding/fresh-key";
import { APP_NAME } from "@/lib/platform/app-config";

/**
 * The naming step of the onboarding flow (`onboardingFlow` on), the first of the flow's steps: the
 * project and its key in one step, then the others at `/onboarding/<projectId>`.
 */
export function CreateProjectForm({
  total,
  organization,
  workspaceName = null,
}: {
  /** How many steps the flow has before the project exists (`readNamingFlow`); naming is the first. */
  total: number;
  organization?: {
    id: string;
    name: string;
    slug: string;
    isFirstProject: boolean;
  };
  /**
   * The workspace's name, prefilled, when this person names it with its first project
   * (`workspaceNameAsked`); null hides the field.
   */
  workspaceName?: string | null;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState<CreateProjectState, FormData>(
    createProjectAction,
    null,
  );

  // The project exists: the flow takes over, its next step first. The key goes with it in this
  // tab's memory, for the traces step to show once more.
  const created = state?.ok ? state : null;
  useEffect(() => {
    if (!created) return;
    freshKeys.keep(created.id, { apiKey: created.apiKey, keyRevealable: created.keyRevealable });
    router.replace(flowHref(created.id));
  }, [created, router]);

  if (created) {
    return (
      <OnboardingCard>
        <p role="status" className="text-center text-sm text-fg-muted">
          {created.name} is ready. Opening the setup…
        </p>
      </OnboardingCard>
    );
  }

  return (
    <OnboardingFlowView
      step="name"
      // The made-up name the field is about to replace says nothing: the product's while asked.
      eyebrow={(workspaceName === null && organization?.name) || APP_NAME}
      closeHref={organization ? `/org/${encodeURIComponent(organization.slug)}` : undefined}
      place={{ index: 1, total }}
      panel={
        <form action={action} className="flex flex-col gap-8">
          {organization && <input type="hidden" name="organizationId" value={organization.id} />}
          {workspaceName !== null ? (
            <section className="flex flex-col gap-2">
              <label htmlFor="workspaceName" className="text-ui font-medium text-fg-muted">
                Workspace
              </label>
              <Input
                id="workspaceName"
                name="workspaceName"
                required
                defaultValue={workspaceName}
                maxLength={64}
              />
            </section>
          ) : null}
          <section className="flex flex-col gap-4">
            <h1
              id="step-name"
              className="pr-10 font-display text-2xl font-bold tracking-tight text-balance text-fg"
            >
              {STEP_GUIDANCE.name.title}
            </h1>
            <Input
              id="name"
              name="name"
              aria-labelledby="step-name"
              required
              autoFocus
              placeholder="support-copilot"
              maxLength={60}
              className="font-mono"
            />
            {state && !state.ok ? (
              <p role="alert" className="text-ui text-danger">
                {state.error}
              </p>
            ) : null}
          </section>
          <Button type="submit" variant="primary" disabled={pending} className="self-start">
            {pending ? "Creating…" : "Create project"}
          </Button>
        </form>
      }
    />
  );
}
