"use client";

import { Button, IconButton } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { toast } from "@ratel/design-system/toast";
import { X } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, useCallback, useMemo, useTransition } from "react";
import { skipOnboardingStepsAction, trackOnboardingActionAction } from "@/app/onboarding/actions";
import { useAgentAsks } from "@/components/console/agent/AgentAsks";
import { StepSeen } from "@/components/console/onboarding/setup/StepSeen";
import { PASSED_PARAM } from "@/lib/console/onboarding/plan/address";
import {
  OnboardingCardContext,
  type OnboardingCardControls,
  useOnboardingCard,
} from "@/lib/contracts/onboarding-card";
import type { OnboardingCardWords } from "@/lib/contracts/onboarding-plan";
import { useHelp, useHelpUndone } from "./HelpPair";
import { useSetupHold } from "./hold";

/** The tall sheet of the deck, in a chunk of its own. */
const SetupDeckCard = dynamic(() => import("./SetupDeckCard").then((all) => all.SetupDeckCard));

/** One card of the setup as the page gives it to the browser (`SetupStep`). */
export type SetupCardView = {
  step: string;
  /** The id of its card in the member's list. */
  cardId: string;
  words: OnboardingCardWords;
  /** The steps that a skip stores. */
  covers: readonly string[];
  /** Its place in the count, from one; null for a card that is not in it. */
  place: number | null;
  total: number | null;
  /** Night before the first run, sunrise after it. */
  mood: "night" | "sunrise";
};

/**
 * A card of the setup: its landscape, its words and its actions on a sheet of the deck, and what it
 * needs on the page beside it (`SetupDeckCard`). It gives both the card's controls
 * (`useOnboardingCard`): the skip, with its Undo, and the next read of the setup.
 */
export function SetupCardFrame({
  projectId,
  card,
  closable = false,
  controls = true,
  actions,
  evidence,
  children,
}: {
  /** Null before the project exists. */
  projectId: string | null;
  card: SetupCardView;
  /** A close button in the first line, for a card whose quiet action is not "Not now". */
  closable?: boolean;
  /** False inside a `SetupCardControls` that is there already. */
  controls?: boolean;
  /** The row of buttons; `SetupCardActions` when absent. */
  actions?: ReactNode;
  evidence?: ReactNode;
  /** Under the text. */
  children?: ReactNode;
}) {
  const { words } = card;
  const drawn = (
    <>
      <SetupDeckCard
        projectId={projectId}
        card={card}
        end={closable ? <CloseCard /> : null}
        actions={actions ?? <SetupCardActions words={words} />}
        evidence={evidence}
      >
        {children}
      </SetupDeckCard>
      {projectId ? (
        <StepSeen
          projectId={projectId}
          step={card.step}
          state="todo"
          place={card.place}
          total={card.total}
        />
      ) : null}
    </>
  );
  return controls ? (
    <SetupCardControls projectId={projectId} card={card}>
      {drawn}
    </SetupCardControls>
  ) : (
    drawn
  );
}

/**
 * What a card of the setup shows behind another one: its paper, its landscape and its words. It
 * listens to nothing and counts nothing, so the card itself can stay out until it is open.
 */
export function SetupCardFace({ card }: { card: SetupCardView }) {
  return <SetupDeckCard card={card} face />;
}

/** The controls of a card, for its frame and for the parts that an edition gives. */
export function SetupCardControls({
  projectId,
  card: { step, place, total, covers },
  children,
}: {
  projectId: string | null;
  card: Pick<SetupCardView, "step" | "place" | "total" | "covers">;
  children: ReactNode;
}) {
  const refresh = useSetupRefresh();
  const [skipping, startSkip] = useTransition();
  const [reading, startRead] = useTransition();
  const { openHelp, closeHelp } = useHelp();
  const [undone, setUndone] = useHelpUndone(step);
  const undoOpens = closeHelp !== null;
  const { setHold } = useSetupHold();
  const passBy = usePassBy(step);
  const controls = useMemo<OnboardingCardControls>(() => {
    const at = { step, place, total };
    const read = () => startRead(() => refresh());
    if (!projectId) {
      // There is no project to keep the skip on: it lasts for this visit.
      const skip = async () => startRead(passBy);
      return { skip, refresh: read, openHelp, closeHelp, acted: () => {}, busy: reading };
    }
    const put = async (skipped: boolean) => {
      const result = await skipOnboardingStepsAction(projectId, covers, skipped, at).catch(() => ({
        ok: false as const,
        error: "The network failed. Try again.",
      }));
      if (result.ok) read();
      else toast({ title: "Couldn't skip this step", description: result.error, tone: "danger" });
      return result.ok;
    };
    return {
      skip: () =>
        new Promise<void>((resolve) => {
          startSkip(async () => {
            if (await put(true)) {
              // A card that held the page to say what failed: the person goes on without it.
              setHold(null);
              toast({
                title: "Skipped for now",
                action: {
                  label: "Undo",
                  onClick: () => {
                    // The message goes, and its button must not keep the focus from the card.
                    const pressed = document.activeElement;
                    if (undoOpens && pressed instanceof HTMLElement) pressed.blur();
                    void put(false).then((isBack) => isBack && setUndone(undone + 1));
                  },
                },
              });
            }
            resolve();
          });
        }),
      refresh: read,
      openHelp,
      closeHelp,
      acted: () => void trackOnboardingActionAction(projectId, at).catch(() => undefined),
      busy: skipping || reading,
    };
  }, [
    projectId,
    step,
    place,
    total,
    covers,
    refresh,
    passBy,
    openHelp,
    closeHelp,
    setHold,
    undone,
    setUndone,
    undoOpens,
    skipping,
    reading,
  ]);
  return (
    <OnboardingCardContext.Provider value={controls}>{children}</OnboardingCardContext.Provider>
  );
}

/** Puts a step off at `/onboarding`: its id goes in the address, and the next step shows. */
function usePassBy(step: string): () => void {
  const router = useRouter();
  const params = useSearchParams();
  return useCallback(() => {
    const next = new URLSearchParams(params);
    next.append(PASSED_PARAM, step);
    router.replace(`/onboarding?${next}`);
  }, [router, params, step]);
}

/** Reads the setup again, on the page and in the floating agent. */
export function useSetupRefresh(): () => void {
  const router = useRouter();
  const reload = useAgentAsks()?.refresh;
  return useMemo(
    () => () => {
      router.refresh();
      void reload?.();
    },
    [router, reload],
  );
}

/** The row of a card with nothing of its own: the quiet button, then the primary one. */
export function SetupCardActions({
  words,
  quiet,
  children,
}: {
  words: OnboardingCardWords;
  /** In place of "Not now". */
  quiet?: ReactNode;
  /** The primary button; the link of the words when absent. */
  children?: ReactNode;
}) {
  const { acted } = useOnboardingCard();
  return (
    <div className="flex w-full items-center justify-between gap-2 py-2">
      <span className="-ml-2.5" data-quiet="">
        {quiet ?? <SkipButton label={words.quiet} />}
      </span>
      {children ??
        (words.primary ? (
          <Link
            href={words.primary.href}
            onClick={acted}
            className={cn(buttonVariants({ variant: "primary" }), "rounded-full")}
          >
            {words.primary.label}
          </Link>
        ) : null)}
    </div>
  );
}

/** "Not now", or the way back from a help card. None when the card has no way to be skipped. */
export function SkipButton({ label = "Not now" }: { label?: string | null }) {
  const { skip, busy } = useOnboardingCard();
  const { hold } = useSetupHold();
  if (label === null) return null;
  return (
    <QuietButton disabled={busy || hold === "busy"} onClick={() => void skip()}>
      {label}
    </QuietButton>
  );
}

export function QuietButton({
  children,
  onClick,
  disabled = false,
  expanded,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  /** For a button that opens something: whether it is open. */
  expanded?: boolean;
}) {
  return (
    <Button
      size="sm"
      variant="ghost"
      className="rounded-full font-normal text-fg-muted"
      disabled={disabled}
      aria-expanded={expanded}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** Closes the card: a help card back to the setup, any other as "Not now" does. */
function CloseCard() {
  const { skip, closeHelp, busy } = useOnboardingCard();
  return (
    <IconButton
      label={closeHelp ? "Back to setup" : "Close this card"}
      size="icon-sm"
      variant="ghost"
      className="-mr-1.5 ml-auto rounded-full"
      icon={<X aria-hidden />}
      disabled={busy}
      onClick={() => (closeHelp ? closeHelp() : void skip())}
    />
  );
}
