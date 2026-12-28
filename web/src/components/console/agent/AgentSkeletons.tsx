import { Skeleton } from "@ratel/design-system/states";

/** Keys for n placeholders that never move. */
function slots(count: number): string[] {
  return Array.from({ length: count }, (_, n) => `slot-${n}`);
}

/**
 * The Agent chat's body while it loads (AgentTab), in the frame's two lower cells
 * (`AgentChatFrame`): the thread list's rows, then an empty chat. The frame draws the title and
 * the sections.
 */
export function AgentChatSkeleton() {
  return (
    <>
      <aside className="flex min-h-0 flex-col border-r border-line" aria-label="Threads">
        <span role="status" className="sr-only">
          Loading the agent…
        </span>
        <div aria-hidden className="flex flex-col gap-2 px-4 pb-2">
          {slots(6).map((slot) => (
            <Skeleton key={slot} className="h-10 w-full" />
          ))}
        </div>
      </aside>
      <section className="min-w-0" aria-label="Chat" />
    </>
  );
}

/**
 * Routines, Memory or Usage while it loads: the body's rows. The page draws the header (the
 * title, the tabs, the description).
 */
export function AgentSectionSkeleton() {
  return (
    <div className="flex flex-col gap-3">
      <span role="status" className="sr-only">
        Loading the agent…
      </span>
      <div aria-hidden className="flex flex-col gap-3">
        {slots(5).map((slot) => (
          <Skeleton key={slot} className="h-16 w-full" />
        ))}
      </div>
    </div>
  );
}
