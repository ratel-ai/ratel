"use client";

import { StatusDot } from "@ratel/design-system/badge";
import { CodeBlock, CopyButton } from "@ratel/design-system/code";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import type { ReactNode } from "react";
import { useRefreshWhile } from "@/components/console/evals/use-refresh-while";
import { fmtCost } from "@/lib/platform/format";
import { formatPercent, formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type {
  GainView,
  LiveRate,
  LiveRow,
  LiveView,
  RunPageModel,
  StandInView,
} from "@/lib/views/harness/page-model";
import type { PlaybookItem } from "@/lib/views/harness/types";
import { ArmCard } from "./ArmCard";
import { playbookSnippets } from "./playbook-snippets";
import { ShipCandidate } from "./ShipCandidate";

/**
 * One run: the arms side by side on the same cases, and under them what the methods learned, so a
 * person reads the text and the regressed cases with the score.
 */
export function HarnessRunView({
  model,
  projectId,
  canShip,
  configUrl,
}: {
  model: RunPageModel;
  projectId: string;
  /** False in a support session, which changes nothing. */
  canShip: boolean;
  /** The address of `GET /v1/agent-config` on this deployment. */
  configUrl: string;
}) {
  useRefreshWhile(model.state.open);
  const learned = model.prompt || model.playbook;
  return (
    <>
      <Facts model={model} />
      {model.outcome ? (
        <Callout tone={model.outcome.tone} title={model.outcome.title}>
          {model.outcome.text}
        </Callout>
      ) : null}
      {model.state.open || !model.arms ? <Progress model={model} /> : null}
      {model.arms ? (
        <Section
          title="Score"
          description={`Each arm ran the same ${model.cases ? `${model.cases.test} test cases` : "test cases"}. No method saw them while it learned.`}
        >
          {model.standIn ? <StandIn standIn={model.standIn} /> : null}
          {model.evaluator === "sandbox" ? (
            <p className="text-ui text-fg-muted">Your own agent ran the cases in a sandbox.</p>
          ) : null}
          {model.comparison ? (
            <p className="text-ui text-fg" data-comparison="">
              {model.comparison}
            </p>
          ) : null}
          <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-4">
            {model.arms.map((arm) => (
              <ArmCard key={arm.arm} arm={arm} />
            ))}
          </div>
          {model.gain ? <Gain gain={model.gain} /> : null}
        </Section>
      ) : null}
      {model.live ? <Live live={model.live} /> : null}
      {learned ? (
        <Section title="What it learned">
          <Callout tone="warning" title="A person must read this text before it goes live">
            Read it together with the regressed cases above. The score shows only what your eval
            checks. In the first test of Harness, the methods learned to hide the agent's earlier
            mistakes from the customer, and the score did not show it.
          </Callout>
          <div className="grid items-start gap-6 xl:grid-cols-2">
            {model.prompt ? (
              <PromptDiff {...model.prompt}>
                <ShipCandidate projectId={projectId} ship={model.prompt.ship} allowed={canShip} />
              </PromptDiff>
            ) : null}
            {model.playbook ? (
              <Lessons {...model.playbook}>
                <ShipCandidate projectId={projectId} ship={model.playbook.ship} allowed={canShip} />
                <h4 className="mt-2 text-sm font-medium text-fg">Read it in your agent</h4>
                <p className="text-ui text-fg-muted">
                  The code adds the live playbook to the system prompt. With no live playbook, the
                  prompt stays as it is. Put a key of this project in RATEL_API_KEY.
                </p>
                <CodeBlock samples={playbookSnippets(configUrl)} />
              </Lessons>
            ) : null}
          </div>
        </Section>
      ) : null}
      {model.notes.length > 0 ? (
        <Section title="Notes">
          <ul className="flex list-disc flex-col gap-1 pl-4 text-ui text-fg-muted">
            {model.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}

function Facts({ model }: { model: RunPageModel }) {
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ui text-fg-muted">
      <StatusDot tone={model.state.tone} label={model.state.label} />
      <span>{model.methods}</span>
      <span>Started {formatTimestamp(model.createdAt)}</span>
      {model.finishedAt ? <span>Ended {formatTimestamp(model.finishedAt)}</span> : null}
      {model.cases ? (
        <span>
          {model.cases.train} cases to learn, {model.cases.validation} to validate,{" "}
          {model.cases.test} to test
        </span>
      ) : null}
      <span>Learning cost {fmtCost(model.spendUsd)}</span>
    </p>
  );
}

function Progress({ model }: { model: RunPageModel }) {
  return (
    <Section title="Progress">
      <ul className="flex flex-col gap-2 text-ui">
        {model.progress.map(({ method, phase, steps, message }) => (
          <li key={method}>
            <span className="font-medium text-fg">{method}</span>{" "}
            <span className="text-fg-muted">
              {phase}, {steps === 1 ? "1 step" : `${steps} steps`}
            </span>
            {message ? <p className="text-xs text-fg-subtle">{message}</p> : null}
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** Who made the scores, when it was not the project's own agent, and how far to trust them. */
function StandIn({ standIn }: { standIn: StandInView }) {
  const { fidelity, madeUpShare, models, warnings } = standIn;
  return (
    <Callout title="A stand-in agent made these scores, not your own agent">
      <p data-fidelity="">
        {fidelity && fidelity.total > 0
          ? `Fidelity: with the prompt as it is, it did what your traces show in ${fidelity.matched} of ${fidelity.total} cases (${formatPercent(fidelity.matched / fidelity.total)}).`
          : "Fidelity: not known. No case could be compared with your traces."}
        {models.length > 0 ? ` It ran on ${models.join(", ")}.` : ""}
        {madeUpShare === null
          ? ""
          : ` A model made up ${formatPercent(madeUpShare)} of the tool answers, because no trace had them.`}
      </p>
      {warnings.map((warning) => (
        <p key={warning}>{warning}</p>
      ))}
    </Callout>
  );
}

/** A change of the pass rate, in points: "+13", "-2", "0". */
function points(change: number): string {
  const rounded = Math.round(change * 100);
  return rounded > 0 ? `+${rounded}` : `${rounded || 0}`;
}

type GainRow = Extract<GainView, { state: "shares" }>["rows"][number];

const GAIN_COLUMNS: readonly Column<GainRow>[] = [
  { id: "name", header: "Candidate", cell: ({ name }) => <span className="text-fg">{name}</span> },
  {
    id: "share",
    header: "Share of the gain",
    align: "right",
    cell: ({ share }) => <span className="tabular-nums">{points(share)} points</span>,
  },
  {
    id: "interval",
    header: "95% interval",
    align: "right",
    cell: ({ low, high }) => (
      <span className="tabular-nums">
        {points(low)} to {points(high)}
      </span>
    ),
  },
];

/** What each candidate brings, and what the playbook adds to the new prompt. */
function Gain({ gain }: { gain: GainView }) {
  return (
    <div className="flex flex-col gap-2" data-gain={gain.state}>
      <h3 className="text-sm font-medium text-fg">What each candidate adds</h3>
      {gain.state === "none" ? (
        <p className="text-ui text-fg-muted">{gain.reason}</p>
      ) : (
        <>
          {gain.onTop ? <p className="text-ui text-fg">{gain.onTop}</p> : null}
          <DataTable
            caption="Share of the gain of each candidate"
            columns={GAIN_COLUMNS}
            rows={gain.rows}
            rowKey={({ kind }) => kind}
          />
          <p className="text-xs text-fg-subtle">
            A share is the mean of what a candidate adds alone and what it adds to the other one.
            The two shares add up to the gain of Both over the baseline, on the{" "}
            {gain.cases === 1 ? "1 case" : `${gain.cases} cases`} with a result in all four arms.
          </p>
        </>
      )}
    </div>
  );
}

function rateCell({ rate, runs }: LiveRate) {
  return (
    <span className="tabular-nums">
      {rate === null ? "Not known" : formatPercent(rate)}
      {runs === null ? null : (
        <span className="text-fg-subtle"> of {runs === 1 ? "1 run" : `${runs} runs`}</span>
      )}
    </span>
  );
}

const LIVE_COLUMNS: readonly Column<LiveRow>[] = [
  { id: "name", header: "Pass rate", cell: ({ name }) => <span className="text-fg">{name}</span> },
  { id: "before", header: "Before", align: "right", cell: ({ before }) => rateCell(before) },
  { id: "after", header: "After", align: "right", cell: ({ after }) => rateCell(after) },
];

/** What the candidate does after its ship, beside what the eval predicted. */
function Live({ live }: { live: LiveView }) {
  return (
    <Section
      title="On live traffic"
      description="Your own scorers, on the runs from the 7 days before and the 7 days after the ship."
    >
      <p className="text-ui" data-live={live.tone}>
        <StatusDot tone={live.tone} label={live.message} />
      </p>
      {live.shippedAt ? (
        <p className="text-ui text-fg-muted">
          {live.what}, live since {formatTimestamp(live.shippedAt)}
        </p>
      ) : null}
      {live.rows.length > 0 ? (
        <DataTable
          caption="Predicted and measured pass rate"
          columns={LIVE_COLUMNS}
          rows={live.rows}
          rowKey={({ id }) => id}
        />
      ) : null}
    </Section>
  );
}

function PromptDiff({
  summary,
  diff,
  children,
}: Pick<NonNullable<RunPageModel["prompt"]>, "summary" | "diff"> & { children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-medium text-fg">New prompt from GEPA</h3>
      {summary ? <p className="text-ui text-fg-muted">{summary}</p> : null}
      <pre
        className="max-h-[36rem] overflow-auto rounded-lg border border-line bg-raised px-3 py-2 text-xs leading-5 whitespace-pre-wrap"
        data-prompt-diff=""
      >
        {diff.map((row, index) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: the rows are a fixed list.
            key={index}
            data-diff-row={row.type}
            className={
              row.type === "add"
                ? "bg-success-subtle text-fg"
                : row.type === "del"
                  ? "bg-danger-subtle text-fg-muted line-through"
                  : "text-fg-muted"
            }
          >
            <span aria-hidden className="mr-2 text-fg-subtle select-none">
              {row.type === "add" ? "+" : row.type === "del" ? "−" : " "}
            </span>
            {row.text || " "}
          </div>
        ))}
      </pre>
      {children}
    </div>
  );
}

const LESSON_COLUMNS: readonly Column<PlaybookItem>[] = [
  {
    id: "lesson",
    header: "Lesson",
    cell: ({ text }) => <span className="block py-2 whitespace-normal text-fg">{text}</span>,
  },
  {
    id: "helped",
    header: "Helped",
    width: "5rem",
    align: "right",
    cell: ({ helpful }) => <span className="tabular-nums">{helpful}</span>,
  },
  {
    id: "harmed",
    header: "Harmed",
    width: "5rem",
    align: "right",
    cell: ({ harmful }) => <span className="tabular-nums">{harmful}</span>,
  },
];

function Lessons({
  summary,
  items,
  markdown,
  children,
}: Omit<NonNullable<RunPageModel["playbook"]>, "ship"> & { children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2" data-playbook="">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-fg">Playbook from ACE</h3>
        <CopyButton text={markdown} label="Copy as Markdown" />
      </div>
      {summary ? <p className="text-ui text-fg-muted">{summary}</p> : null}
      <DataTable
        caption="Lessons of the playbook"
        columns={LESSON_COLUMNS}
        rows={items}
        rowKey={({ id }) => id}
      />
      <p className="text-xs text-fg-subtle">
        How often each lesson helped or harmed a run while ACE learned.
      </p>
      {children}
    </div>
  );
}
