"use client";
import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Input } from "@ratel/design-system/input";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";
import { type CreateProjectState, createProjectAction } from "@/app/onboarding/actions";
import { OnboardingFlowView } from "@/components/console/onboarding/flow/OnboardingFlowView";
import { OnboardingCard } from "@/components/console/onboarding/OnboardingCard";
import { STEP_GUIDANCE } from "@/lib/console/onboarding/flow/guidance";
import { flowHref, type WalkItem } from "@/lib/console/onboarding/flow/walk";
import { freshKeys } from "@/lib/console/onboarding/fresh-key";
import { APP_NAME } from "@/lib/platform/app-config";

/**
 * The naming step of the onboarding flow (`onboardingFlow` on), beside the flow's stepper: the
 * project and its key in one step, then the flow's steps at `/onboarding/<projectId>`.
 */
export function CreateProjectForm({
  items,
  organization,
}: {
  /** The flow's steps before the project exists (`readNamingFlow`), the name current. */
  items: readonly WalkItem[];
  organization?: {
    id: string;
    name: string;
    slug: string;
    isFirstProject: boolean;
  };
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
      projectName={organization?.name ?? APP_NAME}
      items={items}
      panel={
        <form action={action} className="flex flex-col gap-6">
          {organization && <input type="hidden" name="organizationId" value={organization.id} />}
          <section className="flex flex-col gap-4">
            <h2
              id="step-name"
              className="font-display text-xl font-semibold tracking-tight text-fg"
            >
              {STEP_GUIDANCE.name.title}
            </h2>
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
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
            {organization ? (
              <Link
                href={`/org/${encodeURIComponent(organization.slug)}`}
                className={cn(buttonVariants({ variant: "ghost" }), "-ml-3 max-sm:order-last")}
              >
                Cancel
              </Link>
            ) : null}
            <span className="flex-1 max-sm:hidden" />
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? "Creating…" : "Create project"}
            </Button>
          </div>
        </form>
      }
    />
  );
}
