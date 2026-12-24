import { cn } from "@ratel/design-system/cn";

/**
 * The project agent in the onboarding flow, under the badger that stands on the card
 * (`OnboardingFlowFrame`): the badger is its face, so the guide is words only. On the first step
 * it introduces itself; on every later step it says one short line for the step. It is part of
 * the step, so it changes with it (`StepMotion`).
 */
export function AgentGuide({
  intro,
  text,
}: {
  /** The first step: the agent introduces itself. */
  intro: boolean;
  /** What the agent says over this step. */
  text: string;
}) {
  return (
    <aside aria-label="Your project agent" className={cn("flex flex-col", intro ? "gap-1" : "")}>
      {intro ? (
        <>
          <p className="text-ui font-medium text-fg">Hi, I’m your project agent.</p>
          <p className="text-pretty text-sm text-fg-subtle">{text}</p>
        </>
      ) : (
        <p className="text-pretty text-xs text-fg-subtle">{text}</p>
      )}
    </aside>
  );
}
