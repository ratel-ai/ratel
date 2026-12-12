"use client";

import { Button } from "@ratel/design-system/button";
import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  changeAlertAction,
  changeDestinationAction,
} from "@/app/(console)/project/[projectId]/alerts/actions";
import {
  AlertConditionRow,
  AlertMetricFields,
  alertConditionStart,
  conditionThreshold,
} from "@/components/console/alerts/AlertConditionFields";
import { type AlertStarter, OWN_ALERT_START } from "@/lib/console/onboarding/flow/alert-starters";
import type { TraceFilterBarFacets } from "@/lib/synthesis/traces/v2/filters";
import { queryName } from "@/lib/views/dashboards/widget";
import { StepCta } from "../step-cta";
import { ChoiceOption } from "./choice-option";

/** Where the new alert posts: the project's destinations, or the Slack channel of its agent's cards. */
export type AlertTarget =
  | { kind: "destinations"; ids: string[]; label: string }
  | { kind: "channel"; channelId: string; label: string };

/** The choice that opens the step's own form. */
const OWN = "own";

/**
 * The alert step done in place: a ready-made alert where the project's numbers make one (a base),
 * or the person's own, with the alerts page's own fields (any metric and its filters, or RQL; above
 * or below a line over a window; a preview), added with the alerts page's own actions; then the
 * flow goes on. With no ready-made alert, the form alone.
 */
export function AlertPicker({
  projectId,
  nextHref,
  starters,
  facets,
  target,
}: {
  projectId: string;
  nextHref: string;
  starters: readonly AlertStarter[];
  /** The filter values of the alerts page's metric fields. */
  facets: TraceFilterBarFacets;
  target: AlertTarget | null;
}) {
  const router = useRouter();
  const [chosen, setPicked] = useState<string>(starters[0]?.id ?? OWN);
  // A refresh can bring a shorter list: a choice no longer on it falls back to the own form.
  const picked = starters.some((item) => item.id === chosen) ? chosen : OWN;
  const [own, setOwn] = useState(() => alertConditionStart(OWN_ALERT_START, null, 60));
  const [thresholdMissing, setThresholdMissing] = useState(false);
  const [adding, setAdding] = useState(false);
  const starter = starters.find((item) => item.id === picked);
  const ownThreshold = conditionThreshold(own);
  const draft =
    picked === OWN
      ? ownThreshold === null
        ? null
        : {
            name: queryName(own.query),
            query: own.query,
            operator: own.operator,
            threshold: ownThreshold,
            windowMinutes: own.windowMinutes,
          }
      : (starter?.draft ?? null);

  async function add() {
    if (!draft) {
      setThresholdMissing(true);
      return;
    }
    setAdding(true);
    let moved = false;
    try {
      const destinationIds = await destinationsFor(projectId, target);
      if (destinationIds === null) return;
      const result = await changeAlertAction({
        projectId,
        action: "create",
        draft: { ...draft, destinationIds },
      });
      if (!result.ok) {
        toast({ title: "Couldn't add the alert", description: result.error, tone: "danger" });
        return;
      }
      router.push(nextHref);
      moved = true;
    } finally {
      // Kept on after a success: the button stays off until the next step replaces the card.
      if (!moved) setAdding(false);
    }
  }

  const form = (
    <div className="flex flex-col gap-4">
      <AlertMetricFields value={own} onChange={setOwn} facets={facets} />
      <AlertConditionRow
        projectId={projectId}
        value={own}
        onChange={setOwn}
        thresholdMissing={thresholdMissing}
      />
    </div>
  );
  return (
    <div className="flex flex-col gap-5">
      {starters.length > 0 ? (
        <fieldset className="flex flex-col gap-2" disabled={adding}>
          <legend className="sr-only">Alert</legend>
          {starters.map((item) => (
            <ChoiceOption
              key={item.id}
              group="alert"
              selected={item.id === picked}
              onSelect={() => setPicked(item.id)}
              value={item.id}
              name={item.name}
              detail={`${item.detail}. Now ${item.now}.`}
            />
          ))}
          <ChoiceOption
            group="alert"
            selected={picked === OWN}
            onSelect={() => setPicked(OWN)}
            value={OWN}
            name="Create your own"
            detail="Any metric, the line it crosses and over how long."
          />
          {picked === OWN ? <div className="pt-2">{form}</div> : null}
        </fieldset>
      ) : (
        <fieldset disabled={adding}>
          <legend className="sr-only">Alert</legend>
          {form}
        </fieldset>
      )}
      {target ? <p className="text-xs text-fg-subtle">Ratel posts in {target.label}.</p> : null}
      <StepCta>
        <Button variant="primary" loading={adding} onClick={add}>
          Add alert
        </Button>
      </StepCta>
    </div>
  );
}

/** The destinations the alert posts to; the agent's channel is added as one first. Null: it failed. */
async function destinationsFor(
  projectId: string,
  target: AlertTarget | null,
): Promise<string[] | null> {
  if (!target) return [];
  if (target.kind === "destinations") return target.ids;
  const added = await changeDestinationAction({
    projectId,
    action: "add_channel",
    channelId: target.channelId,
  });
  if (!added.ok) {
    toast({ title: "Couldn't add the channel", description: added.error, tone: "danger" });
    return null;
  }
  return [added.destinationId];
}
