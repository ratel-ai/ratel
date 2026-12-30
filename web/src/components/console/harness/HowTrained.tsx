import { CodeBlock } from "@ratel/design-system/code";
import { Disclosure } from "@ratel/design-system/disclosure";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { fmtCost } from "@/lib/platform/format";
import { formatDuration, formatPercent, formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { ArmView, RunPageModel } from "@/lib/views/harness/page-model";
import { playbookSnippets } from "./playbook-snippets";

/** What a person opens to check how the part was trained and tested. Each part is closed. */
export function HowTrained({
  model,
  configUrl,
  shares,
}: {
  model: RunPageModel;
  /** The address of `GET /v1/agent-config` on this deployment. */
  configUrl: string;
  /** What each part adds to the overall score. */
  shares?: ReactNode;
}) {
  const scored = model.arms?.filter(({ state }) => state === "scored") ?? [];
  return (
    <div className="flex flex-col gap-1" data-details="">
      {model.playbook ? (
        <Disclosure title="Read the playbook in your agent">
          <div className="flex flex-col gap-3 pb-4">
            <p className="max-w-3xl text-ui text-fg-muted">
              The code adds the live playbook to the system prompt. With no live playbook, the
              prompt stays as it is. Put a key of this project in RATEL_API_KEY.
            </p>
            <CodeBlock samples={playbookSnippets(configUrl)} />
          </div>
        </Disclosure>
      ) : null}
      <Disclosure title={model.prompt || model.playbook ? "How it was trained" : "About this run"}>
        <div className="flex flex-col gap-6 pb-4">
          <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-3" data-training="">
            {[...model.training, ...answerFacts(model), ...aboutFacts(model)].map(
              ({ id, label, text }) => (
                <div key={id} className="min-w-0">
                  <dt className="text-xs text-fg-subtle">{label}</dt>
                  <dd className="text-ui text-fg wrap-anywhere">{text}</dd>
                </div>
              ),
            )}
          </dl>
          {scored.length > 0 ? (
            <div className="flex max-w-3xl flex-col gap-4 text-ui text-fg-muted">
              <StandIn model={model} />
              {scored.map((arm) => (
                <Interval key={arm.arm} arm={arm} />
              ))}
            </div>
          ) : null}
          {model.notes.length > 0 ? (
            <ul className="flex max-w-3xl list-disc flex-col gap-1 pl-4 text-ui text-fg-muted">
              {model.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : null}
          {shares}
        </div>
      </Disclosure>
    </div>
  );
}

type Fact = RunPageModel["training"][number];

/** What one answer costs and how long it takes, with the old part and with the new one. */
function answerFacts({ gain }: RunPageModel): Fact[] {
  if (!gain) return [];
  const { before, after } = gain;
  const was = (now: number | null, old: number | null, text: (value: number) => string) =>
    now === null ? null : `${text(now)}${old === null ? "" : `, was ${text(old)}`}`;
  const cost = was(after.costUsd, before.costUsd, fmtCost);
  const time = was(after.latencyMs, before.latencyMs, formatDuration);
  return [
    ...(cost ? [{ id: "answer-cost", label: "Cost per answer", text: cost }] : []),
    ...(time ? [{ id: "answer-time", label: "Time per answer", text: time }] : []),
  ];
}

function aboutFacts({ method, evaluator, createdAt, finishedAt }: RunPageModel): Fact[] {
  return [
    { id: "method", label: "Method", text: method },
    ...(evaluator
      ? [
          {
            id: "evaluator",
            label: "Tested on",
            text: evaluator === "sandbox" ? "Your own agent" : "A stand-in agent of Ratel",
          },
        ]
      : []),
    { id: "started", label: "Started", text: formatTimestamp(createdAt) },
    ...(finishedAt ? [{ id: "ended", label: "Ended", text: formatTimestamp(finishedAt) }] : []),
  ];
}

/** Who made the scores, when it was not the project's own agent, and how far to trust them. */
function StandIn({ model: { standIn } }: { model: RunPageModel }) {
  if (!standIn) return null;
  const { summary, oneStep, warnings } = standIn;
  return (
    <div className="flex flex-col gap-2">
      <p>A stand-in agent made the scores, not your own agent.</p>
      <p data-fidelity="">{summary}</p>
      {oneStep ? <p data-one-step="">{oneStep.text}</p> : null}
      {warnings.map((warning) => (
        <p key={warning}>{warning}</p>
      ))}
    </div>
  );
}

/** Where the true pass rate can be: the bar is the 95% interval, the line in it the measured rate. */
function Interval({ arm }: { arm: ArmView }) {
  const { title, passRate, interval, invalid, evalRunHrefs } = arm;
  return (
    <div className="flex flex-col gap-1.5" data-interval="">
      <p className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="font-medium text-fg">{title}</span>
        {evalRunHrefs.length > 0 ? (
          <span className="flex flex-wrap gap-x-3">
            {evalRunHrefs.map((href, at) => (
              <Link
                key={href}
                href={href}
                className="inline-flex items-center gap-1 rounded-md text-xs outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
              >
                {evalRunHrefs.length === 1 ? "Open the eval run" : `Open eval run ${at + 1}`}
                <ArrowUpRight aria-hidden className="size-3" />
              </Link>
            ))}
          </span>
        ) : null}
      </p>
      {interval ? (
        <>
          <div aria-hidden className="relative h-1.5 rounded-full bg-selected">
            <div
              className="absolute inset-y-0 rounded-full bg-fg-faint"
              style={{
                left: `${interval.low * 100}%`,
                width: `${(interval.high - interval.low) * 100}%`,
              }}
            />
            <div
              className="absolute -inset-y-0.5 w-0.5 bg-fg"
              style={{ left: `${(passRate ?? 0) * 100}%` }}
            />
          </div>
          <p className="text-xs text-fg-subtle tabular-nums">
            {formatPercent(passRate)} passed. 95% interval: {formatPercent(interval.low)} to{" "}
            {formatPercent(interval.high)}
          </p>
        </>
      ) : null}
      {invalid > 0 ? (
        <p className="text-xs text-fg-subtle">
          {invalid} more could not be scored and {invalid === 1 ? "is" : "are"} not in the rate.
        </p>
      ) : null}
    </div>
  );
}
