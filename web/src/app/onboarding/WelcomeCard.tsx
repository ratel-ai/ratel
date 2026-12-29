"use client";

import { BadgerMark } from "@ratel/design-system/badger-mark";
import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Input } from "@ratel/design-system/input";
import {
  SPLIT_CARD_NARROW,
  SplitCard,
  SplitCardText,
  SplitCardTitle,
  SplitCardTopic,
} from "@ratel/design-system/split-card";
import { X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useActionState, useEffect, useId, useState, useTransition } from "react";
import { type CreateProjectState, createProjectAction } from "@/app/onboarding/actions";
import { BadgerStrip } from "@/components/console/badgers/BadgerStrip";
import { HowIWork } from "@/components/console/onboarding/setup/HowIWork";
import { QuietButton } from "@/components/console/onboarding/setup/SetupCardFrame";
import { projectRoot } from "@/lib/console/navigation";
import { freshKeys } from "@/lib/console/onboarding/fresh-key";
import type { OnboardingCardWords } from "@/lib/contracts/onboarding-plan";

/** No password manager fills these: they are names, not a sign-in. */
const NO_FILL = {
  autoComplete: "off",
  "data-1p-ignore": true,
  "data-lpignore": "true",
  "data-bwignore": true,
  "data-form-type": "other",
} as const;

/**
 * The welcome card: the project agent says what it does, and the person names the project. The
 * project and its key are made in one step, then the person is on its Overview, where the setup
 * goes on. "See how I work" opens an example beside it. The fields keep what the person typed, also
 * after a refusal.
 */
export function WelcomeCard({
  words,
  organization,
  workspaceName = null,
  fields,
}: {
  words: OnboardingCardWords;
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
  /** The fields that the edition adds (`EditionUi.OnboardingWelcomeFields`). */
  fields?: ReactNode;
}) {
  const router = useRouter();
  const form = useId();
  const title = useId();
  const [how, setHow] = useState(false);
  // Held here, not by the form: a form action resets its fields, and an error must keep them.
  const [workspace, setWorkspace] = useState(workspaceName ?? "");
  const [name, setName] = useState("");
  const [state, action] = useActionState<CreateProjectState, FormData>(createProjectAction, null);
  const [pending, startCreate] = useTransition();

  // The project exists: its Overview takes over. The key goes with the person in this tab's
  // memory, for the traces card to show where a way needs it.
  const created = state?.ok ? state : null;
  useEffect(() => {
    if (!created) return;
    freshKeys.keep(created.id, { apiKey: created.apiKey, keyRevealable: created.keyRevealable });
    router.replace(projectRoot(created.id));
  }, [created, router]);
  // Until the Overview is there the card stays as it is, its button busy.
  const busy = pending || created !== null;
  const first = organization?.isFirstProject ?? true;

  return (
    <form
      id={form}
      // Not `action`: React would reset the fields of the edition, which are its own.
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const data = new FormData(event.currentTarget);
        startCreate(() => action(data));
      }}
      className={cn("mx-auto w-full", how ? "max-w-[1120px]" : SPLIT_CARD_NARROW)}
    >
      {organization ? <input type="hidden" name="organizationId" value={organization.id} /> : null}
      <SplitCard
        aria-labelledby={title}
        className="card-enter"
        foldable={false}
        art={
          <BadgerStrip pose={words.pose ?? undefined} className="h-40">
            <div className="flex h-14 items-center gap-2 px-5 @min-[440px]/split:px-7">
              <BadgerMark className="h-3 w-auto shrink-0 text-art-cream" />
              <span className="text-ui font-medium text-art-cream">Ratel agent</span>
              {first || !organization ? null : (
                <Link
                  href={`/org/${encodeURIComponent(organization.slug)}`}
                  aria-label="Close"
                  className={cn(
                    buttonVariants({ size: "icon-sm", variant: "ghost" }),
                    "-mr-1.5 ml-auto rounded-full text-art-cream hover:bg-art-cream/15 hover:text-art-cream",
                  )}
                >
                  <X aria-hidden />
                </Link>
              )}
            </div>
          </BadgerStrip>
        }
        evidence={how ? <HowIWork /> : undefined}
        actions={
          <div className="flex w-full items-center justify-between gap-2 py-2">
            <span className="-ml-2.5">
              <QuietButton expanded={how} onClick={() => setHow((open) => !open)}>
                {how ? "Hide" : "See how I work"}
              </QuietButton>
            </span>
            <Button type="submit" variant="primary" className="rounded-full" loading={busy}>
              Create project
            </Button>
          </div>
        }
      >
        <SplitCardTopic words={first ? words.topic : ["New project"]} dot="bg-success" />
        <SplitCardTitle id={title} aria-level={1} className="mt-2">
          {words.title}
        </SplitCardTitle>
        <SplitCardText className="mt-3">{words.text}</SplitCardText>
        <div className="mt-6 flex flex-col gap-5">
          <Field label="Name your project">
            {(id) => (
              <Input
                {...NO_FILL}
                id={id}
                name="name"
                required
                autoFocus
                placeholder="support-copilot"
                maxLength={60}
                value={name}
                onChange={(event) => setName(event.currentTarget.value)}
                readOnly={busy}
              />
            )}
          </Field>
          {workspaceName !== null ? (
            <Field label="Name your workspace">
              {(id) => (
                <Input
                  {...NO_FILL}
                  id={id}
                  name="workspaceName"
                  required
                  maxLength={64}
                  value={workspace}
                  onChange={(event) => setWorkspace(event.currentTarget.value)}
                  readOnly={busy}
                />
              )}
            </Field>
          ) : null}
          {fields}
          {state && !state.ok ? (
            <p role="alert" className="text-ui text-danger">
              {state.error}
            </p>
          ) : null}
        </div>
      </SplitCard>
    </form>
  );
}

function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-ui font-medium text-fg-muted">
        {label}
      </label>
      {children(id)}
    </div>
  );
}
