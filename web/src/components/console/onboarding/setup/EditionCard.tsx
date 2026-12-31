import type { EditionUi } from "@/lib/contracts/composition";
import type { OnboardingCardProps } from "@/lib/contracts/onboarding-plan";
import { EditionCardFrame } from "./EditionCardFrame";
import { SetupCardControls, type SetupCardView } from "./SetupCardFrame";

/**
 * A step of the edition: its words and its art in the core's card, with the parts that it gives
 * (`EditionUi.OnboardingCards`). Each part gets the same plain props, and acts through
 * `useOnboardingCard`.
 */
export function EditionCard({
  parts,
  props,
  card,
  help = false,
}: {
  parts: NonNullable<EditionUi["OnboardingCards"]>[string] | undefined;
  props: OnboardingCardProps;
  card: SetupCardView;
  /** Opened from another card, it has a way back to it. */
  help?: boolean;
}) {
  const { Provider, Evidence, Actions } = parts ?? {};
  const projectId = props.project?.id ?? null;
  const drawn = (
    <EditionCardFrame
      projectId={projectId}
      card={card}
      help={help}
      actions={Actions ? <Actions {...props} /> : null}
      evidence={Evidence ? <Evidence {...props} /> : null}
    />
  );
  // The controls are around all of its parts: its `Provider` acts through them too.
  return (
    <SetupCardControls projectId={projectId} card={card}>
      {Provider ? <Provider {...props}>{drawn}</Provider> : drawn}
    </SetupCardControls>
  );
}
