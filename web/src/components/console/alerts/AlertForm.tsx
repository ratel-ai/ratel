"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { Checkbox } from "@ratel/design-system/checkbox";
import { Field, Input } from "@ratel/design-system/input";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";
import { changeAlertAction } from "@/app/(console)/project/[projectId]/alerts/actions";
import { projectSettingsRoot } from "@/lib/console/settings/tabs";
import type { TraceFilterBarFacets } from "@/lib/synthesis/traces/v2/filters";
import { alertHref, alertsHref } from "@/lib/views/alerts/links";
import {
  type AlertDestination,
  type AlertDraft,
  type AlertQuery,
  type AlertRule,
  MAX_ALERT_NAME,
  MAX_PINNED_DASHBOARDS,
} from "@/lib/views/alerts/types";
import { queryName } from "@/lib/views/dashboards/widget";
import { slackErrorText } from "@/lib/views/slack/errors";
import {
  AlertConditionRow,
  AlertMetricFields,
  alertConditionStart,
  conditionThreshold,
} from "./AlertConditionFields";

/** Create or edit an alert on one page: what is measured, the condition, who is told. */
export function AlertForm({
  projectId,
  rule,
  start,
  facets,
  destinations,
  dashboards = [],
  slackLost,
}: {
  projectId: string;
  /** Null: a new one. */
  rule: AlertRule | null;
  /** What a new one measures at first. */
  start: AlertQuery | null;
  facets: TraceFilterBarFacets;
  destinations: readonly AlertDestination[];
  /** The project's dashboards, which the alert's incidents may pin. */
  dashboards?: readonly { id: string; name: string }[];
  /** Channels of a Slack workspace that is not connected any more are among them. */
  slackLost: boolean;
}) {
  const router = useRouter();
  const [condition, setCondition] = useState(() => alertConditionStart(rule, start, 15));
  const [name, setName] = useState(rule?.name ?? "");
  const [chosen, setChosen] = useState<readonly string[]>(
    () =>
      rule?.destinationIds ??
      // One destination is the usual answer.
      (destinations.length === 1 ? [destinations[0].id] : []),
  );
  const [pinned, setPinned] = useState<readonly string[]>(() => rule?.dashboardIds ?? []);
  const [thresholdMissing, setThresholdMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSave] = useTransition();
  const threshold = conditionThreshold(condition);
  const { query, operator, windowMinutes } = condition;
  const defaultName = queryName(query);

  function save(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (threshold === null) {
      setThresholdMissing(true);
      return;
    }
    const draft: AlertDraft = {
      name: name.trim() || defaultName,
      query,
      operator,
      threshold,
      windowMinutes,
      destinationIds: [...chosen],
      dashboardIds: [...pinned],
    };
    startSave(async () => {
      const result = await changeAlertAction(
        rule
          ? { projectId, action: "update", ruleId: rule.id, draft }
          : { projectId, action: "create", draft },
      );
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast({ title: rule ? "Alert saved" : "Alert created", tone: "success" });
      if (rule) router.refresh();
      else router.push(alertHref(projectId, result.ruleId));
    });
  }

  return (
    <form noValidate onSubmit={save} className="flex max-w-3xl flex-col gap-8">
      <Section title="1. Metric">
        <div className="flex flex-col gap-4">
          <AlertMetricFields value={condition} onChange={setCondition} facets={facets} />
        </div>
      </Section>

      <Section title="2. Condition">
        <AlertConditionRow
          projectId={projectId}
          value={condition}
          onChange={setCondition}
          thresholdMissing={thresholdMissing}
        />
      </Section>

      <Section title="3. Notify">
        <div className="flex flex-col gap-4">
          {slackLost ? (
            <Callout tone="danger" title="Slack is disconnected">
              Messages do not reach its channels.{" "}
              <Link href={`${projectSettingsRoot(projectId)}/notifications`} className="underline">
                Connect again
              </Link>
            </Callout>
          ) : null}
          {destinations.length > 0 ? (
            <div className="flex flex-col gap-2">
              {destinations.map(({ id, name: label, ...destination }) => (
                <Checkbox
                  key={id}
                  label={
                    destination.kind === "slack_channel" && destination.accessError && !slackLost
                      ? `Slack: ${label}. ${slackErrorText(destination.accessError)}`
                      : `Slack: ${label}`
                  }
                  checked={chosen.includes(id)}
                  onCheckedChange={(checked) =>
                    setChosen((current) =>
                      checked ? [...current, id] : current.filter((other) => other !== id),
                    )
                  }
                />
              ))}
            </div>
          ) : null}
          {chosen.length === 0 ? (
            <Callout tone="warning" title="This alert notifies nobody">
              {destinations.length > 0 ? (
                "Its state and history are still recorded."
              ) : (
                <>
                  Its state and history are still recorded.{" "}
                  <Link
                    href={`${projectSettingsRoot(projectId)}/notifications`}
                    className="underline"
                  >
                    Add a Slack destination
                  </Link>
                </>
              )}
            </Callout>
          ) : null}
          <Field label="Name" description="The title of the message.">
            {(control) => (
              <Input
                {...control}
                value={name}
                maxLength={MAX_ALERT_NAME}
                autoComplete="off"
                placeholder={defaultName}
                onChange={(event) => setName(event.currentTarget.value)}
              />
            )}
          </Field>
        </div>
      </Section>

      {dashboards.length > 0 ? (
        <Section
          title="4. Dashboards"
          description={`Its incidents show these dashboards first, up to ${MAX_PINNED_DASHBOARDS}.`}
        >
          <div className="flex flex-col gap-2">
            {dashboards.map(({ id, name: label }) => (
              <Checkbox
                key={id}
                label={label}
                checked={pinned.includes(id)}
                disabled={!pinned.includes(id) && pinned.length >= MAX_PINNED_DASHBOARDS}
                onCheckedChange={(checked) =>
                  setPinned((current) =>
                    checked ? [...current, id] : current.filter((other) => other !== id),
                  )
                }
              />
            ))}
          </div>
        </Section>
      ) : null}

      {error ? (
        <Callout tone="danger" title="The alert was not saved">
          {error}
        </Callout>
      ) : null}
      <div className="flex items-center gap-2">
        <Button type="submit" variant="primary" loading={saving}>
          {rule ? "Save alert" : "Create alert"}
        </Button>
        <Link href={alertsHref(projectId)} className={buttonVariants({ variant: "ghost" })}>
          Cancel
        </Link>
      </div>
    </form>
  );
}
