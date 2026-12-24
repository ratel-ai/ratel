"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Textarea } from "@ratel/design-system/input";
import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { changeScorerAction } from "@/app/(console)/project/[projectId]/scorers/actions";
import {
  customDraft,
  type ScorerStarter,
  starterDraft,
} from "@/lib/console/onboarding/flow/scorer-starters";
import { dismissStarterDraft, useStarterDraft } from "../starter-drafts";
import { StepCta } from "../step-cta";
import { AgentDraftNote } from "./agent-draft-note";
import { ChoiceOption as Option } from "./choice-option";

/** The choice of the person's own words: the field above the suggestions. */
const OWN = "own";

/**
 * The scorer step done in place: the person says first what a good run does; the ready-made
 * scorers the project's traces can carry sit under the field, as suggestions. Typing picks the
 * person's own words; a suggestion picks itself. With a project description, the field opens on
 * the project agent's draft (`useStarterDraft`), until the person types or starts over. Nothing is
 * added until "Add scorer", with the scorers page's own action (`changeScorerAction`); then the
 * flow goes on.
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
  const field = useId();
  const agent = useStarterDraft(projectId, "scorer");
  const agentDraft = agent?.status === "ready" ? agent.draft : undefined;
  // The agent's draft fills an empty field once; the person's own words are never replaced.
  // Whether the field started from the agent's draft: its name stays while the person edits it.
  const [startedFromAgent, setStartedFromAgent] = useState(false);
  // The field as typed, for the effect below: it fills only an empty field, once.
  const typed = useRef(criteria);
  typed.current = criteria;
  useEffect(() => {
    if (!agentDraft || typed.current) return;
    setStartedFromAgent(true);
    setCriteria(agentDraft.criteria);
  }, [agentDraft]);
  const fromAgent = !!agentDraft && criteria === agentDraft.criteria;
  const agentNamed = !!agentDraft && startedFromAgent && criteria.trim() !== "";
  const starter = starters.find((item) => item.id === picked);
  const own = customDraft(criteria);
  const draft =
    picked === OWN
      ? own && agentNamed && agentDraft
        ? { ...own, name: agentDraft.name }
        : own
      : starter
        ? starterDraft(starter)
        : null;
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
        <div className="flex flex-col gap-2">
          <label htmlFor={field} className="text-sm font-medium text-fg-muted">
            What does a good run do?
          </label>
          {agent?.status === "pending" || fromAgent ? (
            <AgentDraftNote
              pending={agent?.status === "pending"}
              onDismiss={() => {
                dismissStarterDraft(projectId, "scorer");
                setStartedFromAgent(false);
                setCriteria("");
              }}
            />
          ) : null}
          <Textarea
            id={field}
            value={criteria}
            onChange={(event) => {
              setCriteria(event.currentTarget.value);
              // An emptied field is the person's own from now on, and so is its name.
              if (!event.currentTarget.value.trim()) setStartedFromAgent(false);
              setPicked(OWN);
            }}
            onFocus={() => setPicked(OWN)}
            placeholder="The agent confirms the order number before it refunds anything."
            maxLength={5_000}
            className={cn("min-h-24 transition-opacity", picked !== OWN && "opacity-60")}
          />
        </div>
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
