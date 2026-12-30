"use client";

import { TextPlaceholder } from "@ratel/design-system/states";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { useConsoleLocation } from "@/components/console/shell/console-location";
import { evalsCrumbs, sandboxesCrumbs } from "@/lib/console/crumbs";
import { wizardGoal } from "@/lib/console/sandboxes/create-wizard";

/**
 * The header of the wizard: "New eval" under Evals, or "New sandbox" under Sandboxes. The query says
 * which one, and the shell has it before the page reads anything, so a click shows the right one
 * at once. Outside the shell (the prerender of the page) a placeholder waits for it.
 */
export function WizardHeader() {
  const { search } = useConsoleLocation();
  if (search === undefined) return <ConsoleHeader title={<TextPlaceholder className="w-32" />} />;
  return wizardGoal(new URLSearchParams(search).get("for")) === "eval" ? (
    <ConsoleHeader crumbs={evalsCrumbs()} title="New eval" />
  ) : (
    <ConsoleHeader crumbs={sandboxesCrumbs()} title="New sandbox" />
  );
}
