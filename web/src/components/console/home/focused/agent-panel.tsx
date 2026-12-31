import dynamic from "next/dynamic";
import { type ReactElement, Suspense } from "react";
import { OverviewSetupPanel } from "@/components/console/agent/OverviewSetupPanel";
import { loadOrFallback } from "@/lib/platform/resilient-read";

type Panel = ReactElement | null;

/** The styles of the deck. */
const DeckStyles = dynamic(() =>
  import("@/components/console/agent/deck/DeckStyles").then((module) => module.DeckStyles),
);

/** How long the widgets under the agent's panel wait for it. */
export const PANEL_WAIT_MS = 1_000;

/**
 * The agent's panel for the widgets that come with it. One that is not read in time does not hold
 * them: it then comes on its own. The cards, the setup and the quiet state have the same height, so
 * their room stays free and the widgets do not move.
 */
export function panelInTime(panel: Promise<Panel>): Promise<Panel> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<Panel>((resolve) => {
    timer = setTimeout(() => {
      resolve(
        <DeckKept>
          <Suspense fallback={null}>{panel}</Suspense>
        </DeckKept>,
      );
    }, PANEL_WAIT_MS);
  });
  return Promise.race([panel, late]).finally(() => clearTimeout(timer));
}

/** The panel, or one that says that it could not be read. It never rejects. */
export function readPanel(projectId: string, load: () => Promise<Panel>): Promise<Panel> {
  return loadOrFallback({
    operation: "overview_agent_panel",
    distinctId: `project:${projectId}`,
    fallback: <OverviewSetupPanel projectId={projectId} initial={[]} unread />,
    load,
  });
}

/** The room of the deck, free until the deck is there (`.card-deck-kept` in `deck.css`). */
function DeckKept({ children }: { children: ReactElement }) {
  return (
    <div className="card-deck-kept" data-deck-kept="">
      <DeckStyles />
      <div aria-hidden className="card-deck-space" />
      {children}
    </div>
  );
}
