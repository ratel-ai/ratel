"use client";
import { Button } from "@ratel/design-system/button";
import { Input, Textarea } from "@ratel/design-system/input";
import { useRouter } from "next/navigation";
import { type ReactNode, useActionState, useEffect, useState } from "react";
import { type CreateProjectState, createProjectAction } from "@/app/onboarding/actions";
import {
  OnboardingFlowFrame,
  OnboardingFlowView,
} from "@/components/console/onboarding/flow/OnboardingFlowView";
import { startStarterDrafts } from "@/components/console/onboarding/flow/starter-drafts";
import { AGENT_INTRO, STEP_GUIDANCE } from "@/lib/console/onboarding/flow/guidance";
import { flowStepHref } from "@/lib/console/onboarding/flow/walk";
import { freshKeys } from "@/lib/console/onboarding/fresh-key";

/**
 * The naming step of the onboarding flow (`onboardingFlow` on), the first of the flow's steps: the
 * project agent introduces itself, then the project and its key in one step, then the others at
 * `/onboarding/<projectId>`. An optional line about what the agent does lets the project agent
 * draft a scorer, an alert and a dashboard once the project exists (`startStarterDrafts`). The
 * fields keep what the person typed, also after an error.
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
  // Held here, not by the form: a form action resets its fields, and an error must keep them.
  const [workspace, setWorkspace] = useState(workspaceName ?? "");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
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
    startStarterDrafts(created.id, description, name);
    // The walk goes step by step from here: the sample first, also in a workspace that saw it.
    router.replace(flowStepHref(created.id, "sample"));
  }, [created, router, description, name]);

  // Until the next step's page lands, the form stays as it is, its button busy: the card then
  // turns into that step (`StepMotion`), the form fading out as the step fades in, instead of
  // swapping to a message first.
  const busy = pending || created !== null;

  return (
    <OnboardingFlowFrame
      flow="new"
      closeHref={organization ? `/org/${encodeURIComponent(organization.slug)}` : undefined}
    >
      <OnboardingFlowView
        step="name"
        place={{ index: 1, total }}
        guide={{ intro: true, text: AGENT_INTRO }}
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
                    value={workspace}
                    onChange={(event) => setWorkspace(event.currentTarget.value)}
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
                  value={name}
                  onChange={(event) => setName(event.currentTarget.value)}
                  readOnly={busy}
                />
              </Field>
              <Field id="description" label="What does your agent do? (optional)">
                <Textarea
                  id="description"
                  aria-describedby="description-hint"
                  value={description}
                  onChange={(event) => setDescription(event.currentTarget.value)}
                  placeholder="Answers customer questions about orders and refunds for an online shop."
                  maxLength={500}
                  readOnly={busy}
                  className="min-h-20"
                />
                <p id="description-hint" className="text-xs text-fg-subtle">
                  I draft your first dashboard from it.
                </p>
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
    </OnboardingFlowFrame>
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
