import "@/components/console/agent/deck/deck.css";
import "@/components/console/onboarding/setup/setup-deck.css";
import "./setup-page.css";
import { BadgerMark } from "@ratel/design-system/badger-mark";
import type { ReactNode } from "react";
import { SetupArc } from "@/components/console/onboarding/setup/SetupArc";
import type { SetupCount } from "@/lib/console/onboarding/plan/setup";
import { setupPaper } from "@/lib/views/home/card-paper";

/**
 * `/onboarding` with the look `deck`: a step of the setup before the project exists. The line of the
 * setup, the card and its work stand where the Overview has them, so the next card comes in the same
 * place (`fold.ts`). There is no menu yet, because there is no project to go through.
 */
export function SetupPage({
  progress,
  action,
  children,
}: {
  progress: SetupCount;
  /** At the end of the first line. */
  action?: ReactNode;
  /** The card and what stands beside it (`SetupDeckCard`). */
  children: ReactNode;
}) {
  return (
    <main className="setup-page">
      <header className="setup-page-bar">
        <p>
          <BadgerMark className="h-3.5 w-auto text-brand-cream" />
          Ratel
        </p>
        {action}
      </header>
      <div className="setup-page-body">
        <div className="card-deck">
          <div aria-hidden className="card-deck-light">
            <i data-glow={setupPaper("night")} data-lit="" />
          </div>
          <div className="card-deck-room">
            <div className="card-deck-line">
              <h1>Getting started</h1>
              <div className="card-deck-notes">
                <SetupArc progress={progress} sunny={false} />
              </div>
            </div>
            <div className="card-deck-table">{children}</div>
          </div>
        </div>
      </div>
    </main>
  );
}
