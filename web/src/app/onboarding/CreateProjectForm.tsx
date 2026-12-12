"use client";
import { Button } from "@ratel/design-system/button";
import { Input } from "@ratel/design-system/input";
import { useRouter } from "next/navigation";
import { type ReactNode, useActionState, useEffect } from "react";
import { type CreateProjectState, createProjectAction } from "@/app/onboarding/actions";
import { OnboardingFlowView } from "@/components/console/onboarding/flow/OnboardingFlowView";
import { STEP_GUIDANCE } from "@/lib/console/onboarding/flow/guidance";
import { flowHref } from "@/lib/console/onboarding/flow/walk";
import { freshKeys } from "@/lib/console/onboarding/fresh-key";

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

  // Until the next step's page lands, the form stays as it is, its button busy: the card then
  // turns into that step (`StepMotion`) instead of swapping to a message first.
  const busy = pending || created !== null;

  return (
    <OnboardingFlowView
      step="name"
      closeHref={organization ? `/org/${encodeURIComponent(organization.slug)}` : undefined}
      place={{ index: 1, total }}
      panel={
        <form action={action} className="flex flex-col gap-8">
          {organization && <input type="hidden" name="organizationId" value={organization.id} />}
          <h1
            id="step-name"
            className="pr-10 font-display text-2xl font-semibold tracking-tight text-balance text-fg"
          >
            {workspaceName !== null ? "Name your workspace" : STEP_GUIDANCE.name.title}
          </h1>
          <div className="flex flex-col gap-5">
            {workspaceName !== null ? (
              <Field id="workspaceName" label="Workspace">
                <Input
                  id="workspaceName"
                  name="workspaceName"
                  required
                  autoComplete="off"
                  data-1p-ignore
                  data-lpignore="true"
                  data-bwignore
                  data-form-type="other"
                  defaultValue={workspaceName}
                  maxLength={64}
                  readOnly={busy}
                />
              </Field>
            ) : null}
            <Field id="name" label={workspaceName !== null ? "First project" : null}>
              <Input
                id="name"
                name="name"
                autoComplete="off"
                data-1p-ignore
                data-lpignore="true"
                data-bwignore
                data-form-type="other"
                aria-labelledby={workspaceName !== null ? undefined : "step-name"}
                required
                autoFocus
                placeholder="support-copilot"
                maxLength={60}
                readOnly={busy}
              />
            </Field>
            {state && !state.ok ? (
              <p role="alert" className="text-ui text-danger">
                {state.error}
              </p>
            ) : null}
          </div>
          <Button type="submit" variant="primary" loading={busy} className="self-end">
            Create project
          </Button>
        </form>
      }
    />
  );
}

/** A field and its label, one size for every label of the step. */
function Field({
  id,
  label,
  children,
}: {
  id: string;
  /** None when the step's title names the field. */
  label: string | null;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      {label ? (
        <label htmlFor={id} className="text-sm font-medium text-fg-muted">
          {label}
        </label>
      ) : null}
      {children}
    </div>
  );
}
