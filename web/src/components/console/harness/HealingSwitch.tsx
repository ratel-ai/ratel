"use client";

import { StatusDot } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Switch } from "@ratel/design-system/checkbox";
import { Dialog, DialogClose, DialogContent } from "@ratel/design-system/dialog";
import { Field, Input } from "@ratel/design-system/input";
import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { changeHarnessSettingsAction } from "@/app/(console)/project/[projectId]/improvement/harness/actions";
import { fmtCost } from "@/lib/platform/format";
import type { Tone } from "@/lib/views/harness/history";
import type { SettingsView } from "@/lib/views/harness/settings";
import type { ChangeSettingsInput } from "@/lib/views/harness/settings-as-member";
import type { CandidateKind } from "@/lib/views/harness/types";
import { LowRules, LowRulesLine } from "./RuleWarnings";

const FAILED = { ok: false as const, message: "The settings did not change. Try again." };

/** Whether Ratel trains the open part by itself, what that may cost, and how it goes, in one line. */
export function HealingSwitch({
  projectId,
  part,
  settings,
  status,
  canChange,
}: {
  projectId: string;
  part: CandidateKind;
  settings: Pick<
    SettingsView,
    "parts" | "budget" | "blocked" | "rulesHref" | "replyOnly" | "ruleWarning"
  >;
  status: { tone: Tone; text: string };
  /** False in a support session. */
  canChange: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [limit, setLimit] = useState(String(settings.budget.limitUsd));
  const [pending, startTransition] = useTransition();
  const { budget } = settings;
  const { low, unknown } = settings.ruleWarning;
  const isOn = settings.parts[part];
  const why = isOn ? null : settings.blocked[part];
  const spent = budget.scoringUsd + budget.trainingUsd;

  const change = (input: Omit<ChangeSettingsInput, "projectId">) =>
    startTransition(async () => {
      setProblem(null);
      const answer = await changeHarnessSettingsAction({ projectId, ...input }).catch(() => FAILED);
      if (!answer.ok) return setProblem(answer.message);
      startTransition(() => {
        setOpen(false);
        router.refresh();
      });
    });
  const show = () => {
    setProblem(null);
    setLimit(String(budget.limitUsd));
    setOpen(true);
  };
  const amount = limit.trim() === "" ? Number.NaN : Number(limit);

  const row = (
    <div
      className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1 text-ui"
      data-healing={isOn ? "on" : "off"}
    >
      <Switch
        label="Self-healing"
        checked={isOn}
        disabled={!canChange || pending || why !== null}
        // To turn it on spends money, so the person sees the limit first.
        onCheckedChange={(on) => (on ? show() : change({ [part]: false }))}
      />
      {why ? (
        <span className="min-w-0 flex-1 text-fg-muted">
          {why.split(". ")[0]}.{" "}
          <Link
            href={settings.rulesHref}
            className="rounded-md font-medium text-fg outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
          >
            Open the Scorers page
          </Link>
        </span>
      ) : (
        <StatusDot tone={status.tone} label={status.text} />
      )}
      {problem && !open ? (
        <span role="alert" className="text-danger">
          {problem}
        </span>
      ) : null}
      <span className="ml-auto flex items-center gap-2 text-fg-muted tabular-nums" data-month="">
        {fmtCost(spent)} of {fmtCost(budget.limitUsd)} used this month
        {canChange ? (
          <Button variant="ghost" size="sm" onClick={show}>
            Change limit
          </Button>
        ) : null}
      </span>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={isOn || why ? "Change the monthly limit" : `Let Ratel train the ${part} by itself`}
          description={
            isOn || why
              ? "The limit counts the scoring of live tasks and the training of both parts together, for each calendar month."
              : "Ratel scores up to 200 live tasks a day with your eval rules. When the quality really falls, it trains and tests a new version. Nothing goes live without you."
          }
          className="w-[min(32rem,calc(100vw-2rem))]"
          footer={
            <>
              <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
              <Button
                variant="primary"
                loading={pending}
                disabled={!Number.isFinite(amount) || amount < 0}
                onClick={() =>
                  change({
                    monthlyLimitUsd: amount,
                    ...(isOn || why ? {} : { [part]: true }),
                  })
                }
              >
                {isOn || why ? "Save" : "Turn on"}
              </Button>
            </>
          }
        >
          {problem ? (
            <Callout tone="danger" title="Not changed">
              {problem}
            </Callout>
          ) : null}
          {!isOn && !why ? (
            <>
              {low ? <LowRules low={low} /> : null}
              {unknown ? <p className="text-ui text-fg-muted">{unknown}</p> : null}
              {settings.replyOnly.length > 0 ? (
                <Callout title="These rules will also read the tool calls">
                  {settings.replyOnly.join(", ")}. Until now they read only the reply, so their
                  results can change. Ratel compares only the scores from now on.
                </Callout>
              ) : null}
            </>
          ) : null}
          <Field
            label="Monthly limit in USD"
            description={`Scoring used ${fmtCost(budget.scoringUsd)} and training ${fmtCost(budget.trainingUsd)} this month. Ratel starts no round that could cost more than what is left.`}
          >
            {(control) => (
              <Input
                {...control}
                type="number"
                min={0}
                step={1}
                inputMode="decimal"
                value={limit}
                onChange={(event) => setLimit(event.target.value)}
              />
            )}
          </Field>
        </DialogContent>
      </Dialog>
    </div>
  );
  if (!isOn || (!low && settings.replyOnly.length === 0)) return row;
  return (
    <div className="flex flex-col gap-3">
      {row}
      {low ? <LowRulesLine low={low} /> : null}
      {settings.replyOnly.length > 0 ? (
        <Callout title="These rules read only the reply">
          {settings.replyOnly.join(", ")}. Open each one on the Scorers page and save it. Then its
          judge reads the tool calls, as the tests of Harness do.
        </Callout>
      ) : null}
    </div>
  );
}
