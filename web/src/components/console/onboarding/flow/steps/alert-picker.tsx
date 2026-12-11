"use client";

import { Button } from "@ratel/design-system/button";
import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  changeAlertAction,
  changeDestinationAction,
} from "@/app/(console)/project/[projectId]/alerts/actions";
import type { AlertStarter } from "@/lib/console/onboarding/flow/alert-starters";
import { ChoiceOption } from "./choice-option";

/** Where the new alert posts: the project's destinations, or the Slack channel of its agent's cards. */
export type AlertTarget =
  | { kind: "destinations"; ids: string[]; label: string }
  | { kind: "channel"; channelId: string; label: string };

/**
 * The alert step done in place: pick a ready-made alert, set at about twice what the project does
 * now, and add it with the alerts page's own actions; then the flow goes on.
 */
export function AlertPicker({
  projectId,
  nextHref,
  starters,
  target,
}: {
  projectId: string;
  nextHref: string;
  starters: readonly AlertStarter[];
  target: AlertTarget | null;
}) {
  const router = useRouter();
  const [picked, setPicked] = useState(starters[0]?.id ?? "");
  const [adding, setAdding] = useState(false);
  const starter = starters.find((item) => item.id === picked);
  async function add() {
    if (!starter) return;
    setAdding(true);
    try {
      const destinationIds = await destinationsFor(projectId, target);
      if (destinationIds === null) return;
      const result = await changeAlertAction({
        projectId,
        action: "create",
        draft: { ...starter.draft, destinationIds },
      });
      if (!result.ok) {
        toast({ title: "Couldn't add the alert", description: result.error, tone: "danger" });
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
        <legend className="sr-only">Alert</legend>
        {starters.map((item) => (
          <ChoiceOption
            key={item.id}
            group="alert"
            selected={item.id === picked}
            onSelect={() => setPicked(item.id)}
            value={item.id}
            name={item.name}
            detail={item.now ? `${item.detail}. Now ${item.now}.` : `${item.detail}.`}
          />
        ))}
      </fieldset>
      {target ? <p className="text-xs text-fg-subtle">Ratel posts in {target.label}.</p> : null}
      <div className="flex items-center justify-end gap-4">
        <Button variant="primary" loading={adding} disabled={!starter} onClick={add}>
          Add alert
        </Button>
      </div>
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
