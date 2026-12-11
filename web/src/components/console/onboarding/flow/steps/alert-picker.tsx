"use client";

import { Button } from "@ratel/design-system/button";
import { Input } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  changeAlertAction,
  changeDestinationAction,
} from "@/app/(console)/project/[projectId]/alerts/actions";
import {
  ALERT_FORM_WINDOWS,
  type AlertFormWindow,
  type AlertMetric,
  type AlertStarter,
  customAlertDraft,
  inputOfThreshold,
  thresholdOfInput,
} from "@/lib/console/onboarding/flow/alert-starters";
import { WINDOW_LABELS } from "@/lib/views/alerts/format";
import { ChoiceOption } from "./choice-option";

/** Where the new alert posts: the project's destinations, or the Slack channel of its agent's cards. */
export type AlertTarget =
  | { kind: "destinations"; ids: string[]; label: string }
  | { kind: "channel"; channelId: string; label: string };

/** The choice that opens the step's own form. */
const OWN = "own";

/**
 * The alert step done in place: a ready-made alert where the project's numbers make one (a base),
 * or the person's own (measure, line, window), added with the alerts page's own actions; then the
 * flow goes on. With no ready-made alert, the form alone.
 */
export function AlertPicker({
  projectId,
  nextHref,
  starters,
  metrics,
  target,
}: {
  projectId: string;
  nextHref: string;
  starters: readonly AlertStarter[];
  metrics: readonly AlertMetric[];
  target: AlertTarget | null;
}) {
  const router = useRouter();
  const [chosen, setPicked] = useState<string>(starters[0]?.id ?? OWN);
  // A refresh can bring a shorter list: a choice no longer on it falls back to the own form.
  const picked = starters.some((item) => item.id === chosen) ? chosen : OWN;
  const [own, setOwn] = useState(() => formStart(metrics[0]));
  const [adding, setAdding] = useState(false);
  const starter = starters.find((item) => item.id === picked);
  const ownThreshold = thresholdOfInput(own.metric, own.threshold);
  const draft =
    picked === OWN
      ? ownThreshold === null
        ? null
        : customAlertDraft({
            metric: own.metric,
            threshold: ownThreshold,
            windowMinutes: own.windowMinutes,
          })
      : (starter?.draft ?? null);

  async function add() {
    if (!draft) return;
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
    <OwnAlertForm
      metrics={metrics}
      value={own}
      onChange={setOwn}
      invalid={own.threshold.trim() !== "" && ownThreshold === null}
    />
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
            detail="Pick a measure and the line it crosses."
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
      <div className="flex items-center justify-end gap-4">
        <Button variant="primary" loading={adding} disabled={!draft} onClick={add}>
          Add alert
        </Button>
      </div>
    </div>
  );
}

type OwnAlert = { metric: AlertMetric["id"]; threshold: string; windowMinutes: AlertFormWindow };

function formStart(metric: AlertMetric | undefined): OwnAlert {
  const id = metric?.id ?? "errors";
  return {
    metric: id,
    threshold: inputOfThreshold(id, metric?.threshold ?? 0.05),
    windowMinutes: metric?.windowMinutes ?? 60,
  };
}

/** The measure, "above" a line typed in its unit (with what it is now, on a base), over a window. */
function OwnAlertForm({
  metrics,
  value,
  onChange,
  invalid,
}: {
  metrics: readonly AlertMetric[];
  value: OwnAlert;
  onChange: (next: OwnAlert) => void;
  invalid: boolean;
}) {
  const metric = metrics.find((item) => item.id === value.metric) ?? metrics[0];
  const unit = metric?.inputUnit ?? "%";
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-ui text-fg-muted">
        <Select
          aria-label="Measure"
          className="w-36"
          options={metrics.map((item) => ({ value: item.id, label: item.label }))}
          value={value.metric}
          onValueChange={(next) =>
            onChange(formStart(metrics.find((item) => item.id === next) ?? metric))
          }
        />
        <span>above</span>
        <span className="relative">
          {unit === "$" ? (
            <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-fg-subtle">
              $
            </span>
          ) : null}
          <Input
            aria-label="Threshold"
            aria-invalid={invalid || undefined}
            inputMode="decimal"
            className={unit === "$" ? "w-28 pl-6" : "w-28 pr-7"}
            value={value.threshold}
            onChange={(event) => onChange({ ...value, threshold: event.currentTarget.value })}
          />
          {unit !== "$" ? (
            <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-fg-subtle">
              {unit}
            </span>
          ) : null}
        </span>
        <span>over</span>
        <Select
          aria-label="Window"
          className="w-32"
          options={ALERT_FORM_WINDOWS.map((minutes) => ({
            value: String(minutes),
            label: WINDOW_LABELS[minutes],
          }))}
          value={String(value.windowMinutes)}
          onValueChange={(next) =>
            onChange({ ...value, windowMinutes: Number(next) as AlertFormWindow })
          }
        />
      </div>
      {metric?.now ? <p className="text-xs text-fg-subtle">Now {metric.now}.</p> : null}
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
