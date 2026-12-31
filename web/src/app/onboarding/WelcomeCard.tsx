"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Input } from "@ratel/design-system/input";
import {
  SPLIT_CARD_NARROW,
  SplitCard,
  SplitCardText,
  SplitCardTitle,
} from "@ratel/design-system/split-card";
import { X } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type FormEvent,
  type ReactNode,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
} from "react";
import { type CreateProjectState, createProjectAction } from "@/app/onboarding/actions";
import { useCardLook } from "@/components/console/agent/CardLook";
import { HowIWork } from "@/components/console/onboarding/setup/HowIWork";
import { plainLook } from "@/components/console/onboarding/setup/look";
import {
  QuietButton,
  type SetupCardView,
} from "@/components/console/onboarding/setup/SetupCardFrame";
import { projectRoot } from "@/lib/console/navigation";
import { freshKeys } from "@/lib/console/onboarding/fresh-key";
import type { SetupCount } from "@/lib/console/onboarding/plan/setup";
import { foldInto } from "./fold";
import { submitProject } from "./submit-project";

/* Only the look `deck` loads these, with their styles. */
const SetupPage = dynamic(() => import("./SetupPage").then((module) => module.SetupPage));
const SetupDeckCard = dynamic(() =>
  import("@/components/console/onboarding/setup/SetupDeckCard").then((all) => all.SetupDeckCard),
);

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
  card,
  progress,
  organization,
  workspaceName = null,
  fields,
}: {
  card: SetupCardView;
  /** The place of the step in the setup. */
  progress: SetupCount;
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
  const { words } = card;
  const router = useRouter();
  const deck = useCardLook() === "deck";
  const form = useId();
  const title = useId();
  const [how, setHow] = useState(false);
  // Held here, not by the form: a form action resets its fields, and an error must keep them.
  const [workspace, setWorkspace] = useState(workspaceName ?? "");
  const [name, setName] = useState("");
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  // The project exists: its Overview takes over. The key goes with the person in this tab's
  // memory, for the traces card to show where a way needs it.
  const open = (projectId: string) => {
    const go = () => router.replace(projectRoot(projectId));
    if (deck) foldInto(go);
    else go();
  };
  const [state, create] = useActionState<CreateProjectState, FormData>(
    (before, data) =>
      submitProject(data, {
        create: (values) => createProjectAction(before, values),
        keep: freshKeys.keep,
        isHere: () => here.current,
        open,
      }),
    null,
  );
  const [pending, startCreate] = useTransition();
  // Until the Overview is there the card stays as it is, its button busy.
  const busy = pending || state?.ok === true;
  const first = organization?.isFirstProject ?? true;
  // Not `action`: React would reset the fields of the edition, which are its own.
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    startCreate(() => create(data));
  };
  const organizationId = organization ? (
    <input type="hidden" name="organizationId" value={organization.id} />
  ) : null;
  const close =
    first || !organization
      ? undefined
      : (className: string) => (
          <Link
            href={`/org/${encodeURIComponent(organization.slug)}`}
            aria-label="Close"
            className={cn(
              buttonVariants({ size: "icon-sm", variant: "ghost" }),
              "rounded-full",
              className,
            )}
          >
            <X aria-hidden />
          </Link>
        );
  const look = plainLook({
    topic: first ? words.topic : ["New project"],
    pose: words.pose,
    className: "h-40",
    close: close && ((className) => close(cn("-mr-1.5 ml-auto", className))),
  });
  const nameInput = (id: string) => (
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
  );
  const workspaceField =
    workspaceName !== null ? (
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
    ) : null;
  const problem =
    state && !state.ok ? (
      <p role="alert" className="text-ui text-danger">
        {state.error}
      </p>
    ) : null;
  const submit = (
    <Button type="submit" variant="primary" className="rounded-full" loading={busy}>
      Create project
    </Button>
  );
  const seeHow = (
    <QuietButton expanded={how} onClick={() => setHow((open) => !open)}>
      {how ? "Hide" : "See how I work"}
    </QuietButton>
  );

  if (deck) {
    return (
      <SetupPage progress={progress} action={close?.("")}>
        <SetupDeckCard
          card={card}
          evidence={
            <>
              <form
                id={form}
                onSubmit={onSubmit}
                aria-labelledby={`${card.cardId}-title`}
                className="setup-form"
              >
                {organizationId}
                <Field label="Name your project">{nameInput}</Field>
                {workspaceField}
                {fields}
                {problem}
                <div className="setup-form-actions">
                  {submit}
                  {seeHow}
                </div>
              </form>
              {how ? (
                <div className="setup-how">
                  <HowIWork />
                </div>
              ) : null}
            </>
          }
        />
      </SetupPage>
    );
  }

  return (
    <form
      id={form}
      onSubmit={onSubmit}
      className={cn("mx-auto w-full", how ? "max-w-[1120px]" : SPLIT_CARD_NARROW)}
    >
      {organizationId}
      <SplitCard
        aria-labelledby={title}
        className="card-enter"
        foldable={false}
        {...look.card}
        evidence={how ? <HowIWork /> : undefined}
        actions={
          <div className="flex w-full items-center justify-between gap-2 py-2">
            <span className="-ml-2.5">{seeHow}</span>
            {submit}
          </div>
        }
      >
        {look.lead}
        <SplitCardTitle id={title} aria-level={1} className={look.under.title}>
          {words.title}
        </SplitCardTitle>
        <SplitCardText className={look.under.text}>{words.text}</SplitCardText>
        <div className="mt-6 flex flex-col gap-5">
          <Field label="Name your project">{nameInput}</Field>
          {workspaceField}
          {fields}
          {problem}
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
