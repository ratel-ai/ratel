"use client";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useActionState, useEffect } from "react";
import { type CreateProjectState, createProjectAction } from "@/app/onboarding/actions";
import { OnboardingCard } from "@/components/console/onboarding/OnboardingCard";
import { OnboardingEmblem } from "@/components/console/onboarding/OnboardingEmblem";
import { flowHref } from "@/lib/console/onboarding/flow/walk";
import { freshKeys } from "@/lib/console/onboarding/fresh-key";
import { APP_NAME } from "@/lib/platform/app-config";

/**
 * The naming step of the onboarding flow (`onboardingFlow` on): the project and its key in one
 * step, then the flow's steps at `/onboarding/<projectId>`.
 */
export function CreateProjectForm({
  emblem,
  organization,
}: {
  /** The badge heading the naming step: the edition's (`EditionUi.OnboardingArt`), else the mark. */
  emblem?: ReactNode;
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
    <OnboardingCard>
      {organization && (
        <Link
          href={`/org/${encodeURIComponent(organization.slug)}`}
          className="mb-6 inline-flex items-center gap-1.5 font-mono text-xs text-warm-muted transition-colors hover:text-cream"
        >
          <ArrowLeft className="size-3.5" aria-hidden />
          Cancel
        </Link>
      )}
      <header className="flex flex-col items-center gap-4 text-center">
        {emblem ?? <OnboardingEmblem />}
        <div className="eyebrow flex items-center gap-1.5">
          <span className="inline-block size-1.5 rounded-full bg-accent-mark" aria-hidden />
          {organization ? organization.name : `${APP_NAME}`}
        </div>
        <div className="space-y-2">
          <h1 className="font-display text-2xl font-bold tracking-tight text-cream">
            {organization && !organization.isFirstProject
              ? "New project"
              : "Set up your first project"}
          </h1>
          <p className="mx-auto max-w-sm text-pretty text-sm text-warm-muted">
            {organization && !organization.isFirstProject
              ? `Create another agent in ${organization.name}. We'll issue an API key and show you how to start sending context data.`
              : "Name your agent. We'll issue an API key and show you how to start sending context data."}
          </p>
        </div>
      </header>

      <form action={action} className="mt-7 flex w-full flex-col gap-3">
        {organization && <input type="hidden" name="organizationId" value={organization.id} />}
        <label
          htmlFor="name"
          className="text-left font-mono text-xs uppercase tracking-wide text-warm-muted"
        >
          Agent name
        </label>
        <input
          id="name"
          name="name"
          type="text"
          required
          // biome-ignore lint/a11y/noAutofocus: the one field on a first-run screen, as upstream has it
          autoFocus
          placeholder="support-copilot"
          maxLength={60}
          className="rounded-lg border border-forest-300 bg-base-deep/60 px-4 py-2.5 font-mono text-cream placeholder:text-warm-muted/60 focus:border-accent-mark focus:outline-none"
        />
        {state && !state.ok && (
          <p className="text-left font-mono text-sm text-accent-mark">{state.error}</p>
        )}
        <button
          type="submit"
          disabled={pending}
          className="mt-1 rounded-lg bg-cream px-5 py-2.5 text-sm font-medium text-base-deep shadow-sm transition-colors hover:bg-cream-dim disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? "Creating…" : "Create project & get API key"}
        </button>
      </form>
    </OnboardingCard>
  );
}
