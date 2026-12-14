import { BadgerMark } from "@ratel/design-system/badger-mark";
import { Button } from "@ratel/design-system/button";
import { DotLoader } from "@ratel/design-system/dot-matrix";

/**
 * One quiet line over a step's fields while the project agent's starter draft is in them, or
 * while it is still being written. "Start over" puts the draft aside: the fields go back to the
 * person's own, and the draft does not come back.
 */
export function AgentDraftNote({
  pending,
  onDismiss,
}: {
  pending: boolean;
  onDismiss?: () => void;
}) {
  if (pending)
    return (
      <p className="flex items-center gap-2 text-xs text-fg-subtle">
        <DotLoader label="Your project agent is drafting this from your description" size="sm" />
        <span aria-hidden>Drafting this from your description…</span>
      </p>
    );
  return (
    <div className="flex items-start gap-3 text-xs text-fg-subtle">
      <span className="flex min-w-0 flex-1 items-start gap-2">
        <BadgerMark aria-hidden className="mt-0.5 h-2.5 w-auto shrink-0 text-fg-subtle" />
        <span>
          Drafted by your project agent from your description. Change it, save it or skip it.
        </span>
      </span>
      {onDismiss ? (
        <Button
          variant="ghost"
          size="sm"
          className="-my-1 h-6 shrink-0 px-2 text-xs"
          onClick={onDismiss}
        >
          Start over
        </Button>
      ) : null}
    </div>
  );
}
