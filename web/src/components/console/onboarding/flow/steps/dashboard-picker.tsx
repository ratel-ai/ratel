"use client";

import { Button } from "@ratel/design-system/button";
import { Input } from "@ratel/design-system/input";
import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { changeDashboardAction } from "@/app/(console)/project/[projectId]/dashboards/actions";
import {
  type DashboardChoice,
  ownDashboardName,
} from "@/lib/console/onboarding/flow/dashboard-choices";
import { StepCta } from "../step-cta";
import { ChoiceOption } from "./choice-option";

/** The choice that opens the name field. */
const OWN = "own";

/**
 * The dashboards step done in place: a template of the templates page (the ones the project's data
 * fills first, the others with what they lack), or a dashboard of the person's own, started empty,
 * made with the dashboards page's own action; then the flow goes on.
 */
export function DashboardPicker({
  projectId,
  nextHref,
  choices,
}: {
  projectId: string;
  nextHref: string;
  choices: readonly DashboardChoice[];
}) {
  const router = useRouter();
  const [chosen, setPicked] = useState<string>(choices[0]?.id ?? OWN);
  // A refresh can bring a shorter list: a choice no longer on it falls back to the own form.
  const picked = choices.some((item) => item.id === chosen) ? chosen : OWN;
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const own = picked === OWN ? ownDashboardName(name) : null;
  const ready = picked === OWN ? own !== null : choices.some((choice) => choice.id === picked);

  async function add() {
    if (!ready) return;
    setAdding(true);
    let moved = false;
    try {
      const result = await changeDashboardAction(
        own !== null
          ? { projectId, action: "create", name: own }
          : { projectId, action: "create-template", template: picked },
      );
      if (!result.ok) {
        toast({ title: "Couldn't add the dashboard", description: result.error, tone: "danger" });
        return;
      }
      router.push(nextHref);
      moved = true;
    } finally {
      // Kept on after a success: the button stays off until the next step replaces the card.
      if (!moved) setAdding(false);
    }
  }

  const nameField = (
    <Input
      aria-label="Dashboard name"
      autoComplete="off"
      data-1p-ignore
      data-lpignore="true"
      data-bwignore
      data-form-type="other"
      autoFocus={choices.length > 0}
      value={name}
      onChange={(event) => setName(event.currentTarget.value)}
      placeholder="Support desk"
      maxLength={80}
    />
  );
  return (
    <div className="flex flex-col gap-5">
      <fieldset className="flex flex-col gap-2" disabled={adding}>
        <legend className="sr-only">Dashboard</legend>
        {choices.length > 0 ? (
          <>
            {choices.map((choice) => (
              <ChoiceOption
                key={choice.id}
                group="dashboard"
                selected={choice.id === picked}
                onSelect={() => setPicked(choice.id)}
                value={choice.id}
                name={choice.name}
                detail={choice.description}
                note={
                  choice.missing.length > 0
                    ? `${choice.missing.join(". ")}. It fills in once the data arrives.`
                    : undefined
                }
              />
            ))}
            <ChoiceOption
              group="dashboard"
              selected={picked === OWN}
              onSelect={() => setPicked(OWN)}
              value={OWN}
              name="Create your own"
              detail="Start empty and add charts later."
            />
            {picked === OWN ? <div className="pt-2">{nameField}</div> : null}
          </>
        ) : (
          nameField
        )}
      </fieldset>
      <StepCta>
        <Button variant="primary" loading={adding} disabled={!ready} onClick={add}>
          Add dashboard
        </Button>
      </StepCta>
    </div>
  );
}
