"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Textarea } from "@ratel/design-system/input";
import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { changeScorerAction } from "@/app/(console)/project/[projectId]/scorers/actions";
import {
  customDraft,
  type ScorerStarter,
  starterDraft,
} from "@/lib/console/onboarding/flow/scorer-starters";
import { StepCta } from "../step-cta";
import { ChoiceOption as Option } from "./choice-option";

/** The choice of the person's own words: the field above the suggestions. */
const OWN = "own";

/**
 * The scorer step done in place: the person says first what a good run does; the ready-made
 * scorers the project's traces can carry sit under the field, as suggestions. Typing picks the
 * person's own words; a suggestion picks itself. Nothing is added until "Add scorer", with the
 * scorers page's own action (`changeScorerAction`); then the flow goes on.
 */
export function ScorerPicker({
  projectId,
  nextHref,
  starters,
}: {
  projectId: string;
  nextHref: string;
  /** The ready-made scorers the project's traces can carry (`scorerStarters`). */
  starters: readonly ScorerStarter[];
}) {
  const router = useRouter();
  const [chosen, setPicked] = useState<string>(OWN);
  // A refresh can bring a shorter list: a choice no longer on it falls back to the person's words.
  const picked = starters.some((item) => item.id === chosen) ? chosen : OWN;
  const [criteria, setCriteria] = useState("");
  const [adding, setAdding] = useState(false);
  const starter = starters.find((item) => item.id === picked);
  const draft = picked === OWN ? customDraft(criteria) : starter ? starterDraft(starter) : null;
  async function add() {
    if (!draft) return;
    setAdding(true);
    let moved = false;
    try {
      const result = await changeScorerAction({ projectId, action: "create", draft });
      if (!result.ok) {
        toast({ title: "Couldn't add the scorer", description: result.error, tone: "danger" });
        return;
      }
      router.push(nextHref);
      moved = true;
    } finally {
      // Kept on after a success: the button stays off until the next step replaces the card.
      if (!moved) setAdding(false);
    }
  }
  return (
    <div className="flex flex-col gap-5">
      <fieldset className="flex flex-col gap-5" disabled={adding}>
        <legend className="sr-only">Scorer</legend>
        <Textarea
          aria-label="What a good run does"
          autoFocus
          value={criteria}
          onChange={(event) => {
            setCriteria(event.currentTarget.value);
            setPicked(OWN);
          }}
          onFocus={() => setPicked(OWN)}
          placeholder="The agent confirms the order number before it refunds anything."
          maxLength={5_000}
          className={cn("min-h-24 transition-opacity", picked !== OWN && "opacity-60")}
        />
        {starters.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-xs font-medium text-fg-subtle">Or start from a suggestion</p>
            {starters.map((item) => (
              <Option
                key={item.id}
                group="scorer"
                selected={item.id === picked}
                onSelect={() => setPicked(item.id)}
                value={item.id}
                name={item.name}
                detail={item.detail}
              />
            ))}
          </div>
        ) : null}
      </fieldset>
      <StepCta>
        <Button variant="primary" loading={adding} disabled={!draft} onClick={add}>
          Add scorer
        </Button>
      </StepCta>
    </div>
  );
}
