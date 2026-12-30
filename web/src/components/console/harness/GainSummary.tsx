import { StatusDot } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { fmtCost } from "@/lib/platform/format";
import { formatDuration, formatPercent } from "@/lib/synthesis/traces/v2/format";
import type { ArmView, GainView, RunPageModel } from "@/lib/views/harness/page-model";

/** What the run gained, first and large, and under it what the gain rests on and costs. */
export function GainSummary({ model }: { model: RunPageModel }) {
  const { gain } = model;
  const facts = factsOf(model);
  const failed = model.arms?.filter(({ state }) => state === "failed") ?? [];
  if (!gain && facts.length === 0 && failed.length === 0) return null;
  return (
    <section
      aria-label="Summary"
      data-summary={gain?.kind ?? "none"}
      className="flex flex-col gap-4 rounded-lg border border-line bg-raised p-5 shadow-card"
    >
      {gain ? <Gain gain={gain} /> : null}
      {failed.map(({ arm, title, message }) => (
        <div key={arm} className="text-ui">
          <StatusDot tone="danger" label={`${title}: could not be scored`} />
          {message ? <p className="text-xs text-fg-subtle">{message}</p> : null}
        </div>
      ))}
      {facts.length > 0 ? (
        <dl
          className={cn(
            "grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-3 xl:grid-cols-6",
            (gain || failed.length > 0) && "border-t border-line pt-4",
          )}
        >
          {facts.map(({ label, value }) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs text-fg-subtle">{label}</dt>
              <dd className="text-sm font-medium text-fg tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

/** Only a gain that the test proves is green: another one must not look like a success. */
const HEADLINE: Record<GainView["kind"], string> = {
  better: "text-success",
  worse: "text-danger",
  close: "text-fg",
  unreliable: "text-fg",
};

function Gain({ gain }: { gain: GainView }) {
  const { kind, headline, text, before, after, against, labels } = gain;
  const quiet = kind === "close" || kind === "unreliable";
  return (
    <div className="grid items-center gap-x-10 gap-y-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
      <div className="flex flex-col gap-1">
        <h2 className="text-xs text-fg-subtle">
          {kind === "better" ? "Gained in the test" : "Measured in the test"}
        </h2>
        <p className="flex items-center gap-2.5">
          <span className="numeral text-fg-muted">
            <span className="sr-only">Before </span>
            {formatPercent(before.passRate)}
          </span>
          <ArrowRight aria-hidden className="size-5 text-fg-subtle" />
          <span className={cn("numeral-lg", quiet ? "text-fg-muted" : "text-fg")}>
            <span className="sr-only">after </span>
            {formatPercent(after.passRate)}
          </span>
        </p>
        <p className={cn("text-sm font-semibold", HEADLINE[kind])} data-gain={kind}>
          {headline}
        </p>
        <p className="text-xs text-fg-muted" data-against="">
          {against}
        </p>
      </div>
      <div className="flex flex-col gap-2.5">
        <Rate label={labels.before} arm={before} color="bg-fg-faint" />
        <Rate
          label={labels.after}
          arm={after}
          color={kind === "better" ? "bg-success" : "bg-fg-muted"}
        />
        <p className="text-ui text-fg-muted">{text}</p>
      </div>
    </div>
  );
}

function Rate({ label, arm, color }: { label: string; arm: ArmView; color: string }) {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)_4.5rem] items-center gap-3 text-ui">
      <span className="text-fg">{label}</span>
      <span aria-hidden className="h-2 overflow-hidden rounded-full bg-mark-track">
        <span
          className={cn("block h-full rounded-full", color)}
          style={{ width: `${(arm.passRate ?? 0) * 100}%` }}
        />
      </span>
      <span className="text-right text-xs text-fg-muted tabular-nums">
        {arm.passed} of {arm.scored}
      </span>
    </div>
  );
}

/** Only what the run measured: a fact that nobody knows has no place here. */
function factsOf(model: RunPageModel): Array<{ label: string; value: ReactNode }> {
  const { gain, cases, tried, state, spendUsd } = model;
  const was = (
    pick: (arm: ArmView) => number | null,
    text: (value: number) => string,
  ): string | null => {
    const [before, after] = gain ? [pick(gain.before), pick(gain.after)] : [null, null];
    if (after === null) return null;
    return before === null ? text(after) : `${text(after)}, was ${text(before)}`;
  };
  const cost = was(({ costUsd }) => costUsd, fmtCost);
  const time = was(({ latencyMs }) => latencyMs, formatDuration);
  const learned = cases?.train ?? 0;
  return [
    ...(learned > 0
      ? [
          {
            label: "Learned from",
            value: learned === 1 ? "1 past answer" : `${learned} past answers`,
          },
        ]
      : []),
    ...(tried === null
      ? []
      : [{ label: model.method === "ACE" ? "Playbooks tried" : "Prompts tried", value: tried }]),
    ...(gain && gain.kind !== "unreliable"
      ? [
          {
            label: "Test cases",
            value: `${gain.after.better.length} better, ${gain.after.worse.length} worse`,
          },
        ]
      : []),
    ...(cost ? [{ label: "Cost per answer", value: cost }] : []),
    ...(time ? [{ label: "Time per answer", value: time }] : []),
    ...(spendUsd > 0
      ? [
          {
            label: state.open ? "Learning cost until now" : "Learning cost",
            value: fmtCost(spendUsd),
          },
        ]
      : []),
  ];
}
