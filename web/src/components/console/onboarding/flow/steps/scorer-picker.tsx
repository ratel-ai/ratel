"use client";

import { Button } from "@ratel/design-system/button";
import { Textarea } from "@ratel/design-system/input";
import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { changeScorerAction } from "@/app/(console)/project/[projectId]/scorers/actions";
import {
  customDraft,
  SCORER_STARTERS as STARTERS,
  starterDraft,
} from "@/lib/console/onboarding/flow/scorer-starters";
import { ChoiceOption as Option } from "./choice-option";

/** The choice that opens a field for the person's own criteria. */
const OWN = "own";

/**
 * The scorer step done in place: pick a ready-made scorer, or write what a good run does, and add
 * it with the scorers page's own action (`changeScorerAction`); then the flow goes on.
 */
export function ScorerPicker({ projectId, nextHref }: { projectId: string; nextHref: string }) {
  const router = useRouter();
  const [picked, setPicked] = useState(STARTERS[0]?.id ?? "");
  const [criteria, setCriteria] = useState("");
  const [adding, setAdding] = useState(false);
  const starter = STARTERS.find((item) => item.id === picked);
  const draft = picked === OWN ? customDraft(criteria) : starter ? starterDraft(starter) : null;
  async function add() {
    if (!draft) return;
    setAdding(true);
    try {
      const result = await changeScorerAction({ projectId, action: "create", draft });
      if (!result.ok) {
        toast({ title: "Couldn't add the scorer", description: result.error, tone: "danger" });
        return;
      }
      router.push(nextHref);
    } finally {
      setAdding(false);
    }
  }
  return (
    <div className="flex flex-col gap-5">
      <fieldset className="flex flex-col gap-2" disabled={adding}>
        <legend className="sr-only">Scorer</legend>
        {STARTERS.map((starter) => {
          const selected = starter.id === picked;
          return (
            <Option
              key={starter.id}
              group="scorer"
              selected={selected}
              onSelect={() => setPicked(starter.id)}
              value={starter.id}
              name={starter.name}
              detail={starter.detail}
            />
          );
        })}
        <Option
          group="scorer"
          selected={picked === OWN}
          onSelect={() => setPicked(OWN)}
          value={OWN}
          name="Write your own"
          detail="Say what a good run does. A model checks it."
        />
        {picked === OWN ? (
          <Textarea
            aria-label="What a good run does"
            autoFocus
            value={criteria}
            onChange={(event) => setCriteria(event.currentTarget.value)}
            placeholder="The agent confirms the order number before it refunds anything."
            maxLength={5_000}
            className="min-h-24"
          />
        ) : null}
      </fieldset>
      <div className="flex items-center justify-end gap-4">
        <Button variant="primary" loading={adding} disabled={!draft} onClick={add}>
          Add scorer
        </Button>
      </div>
    </div>
  );
}
