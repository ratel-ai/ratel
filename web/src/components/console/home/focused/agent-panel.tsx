import dynamic from "next/dynamic";
import { type ReactElement, Suspense } from "react";
import { OverviewSetupPanel } from "@/components/console/agent/OverviewSetupPanel";
import type { CardLook } from "@/lib/contracts/card-look";
import { loadOrFallback } from "@/lib/platform/resilient-read";

type Panel = ReactElement | null;

/** The styles of the deck, for the look `deck` only. */
const DeckStyles = dynamic(() =>
  import("@/components/console/agent/deck/DeckStyles").then((module) => module.DeckStyles),
);

/** How long the widgets under the agent's panel wait for it. */
export const PANEL_WAIT_MS = 1_000;

/**
 * The agent's panel for the widgets that come with it. One that is not read in time does not hold
 * them: it then comes on its own. In the look `deck` the cards, the setup and the quiet state
 * have the same height, so their room stays free and the widgets do not move. In the look `plain` it
 * moves them.
 */
export function panelInTime(panel: Promise<Panel>, look: Promise<CardLook>): Promise<Panel> {
  let timer: NodeJS.Timeout | undefined;
  let known: CardLook = "plain";
  const read = look.then(
    (value) => {
      known = value;
    },
    () => {},
  );
  const inTime = Promise.all([panel, read]).then(([drawn]) =>
    known === "deck" && drawn ? <DeckRoom>{drawn}</DeckRoom> : drawn,
  );
  const late = new Promise<Panel>((resolve) => {
    timer = setTimeout(() => {
      const alone = <Suspense fallback={null}>{panel}</Suspense>;
      resolve(known === "deck" ? <DeckRoom late>{panel}</DeckRoom> : alone);
    }, PANEL_WAIT_MS);
  });
  return Promise.race([inTime, late]).finally(() => clearTimeout(timer));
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

/**
 * The room of the deck (`.card-deck-kept` in `deck.css`), free until a late deck is there. A deck in
 * time stands in it too: a refresh then keeps the panel, with what the person did in it.
 */
function DeckRoom({
  late = false,
  children,
}: {
  late?: boolean;
  children: Panel | Promise<Panel>;
}) {
  return (
    <div className="card-deck-kept" data-late={late ? "" : undefined}>
      <DeckStyles />
      <div aria-hidden className="card-deck-space" />
      <Suspense fallback={null}>{children}</Suspense>
    </div>
  );
}
