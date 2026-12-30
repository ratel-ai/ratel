import type { ReactNode } from "react";
import { Trend } from "@/components/console/health/primitives/Sparkline";
import { formatDuration } from "@/lib/synthesis/traces/v2/format";
import type { CardEvidenceData } from "@/lib/views/home/card-evidence";
import { overTime } from "@/lib/views/home/pictures/choose";
import { Bar, PreviewLine } from "./parts";

/**
 * The evidence that the `plain` look draws in its own way: that look has no picture in the message,
 * so the evidence shows the count of an eval, and a card in one column has a small picture of it.
 * This file goes with the look.
 */

type Data<K extends CardEvidenceData["kind"]> = Extract<CardEvidenceData, { kind: K }>;

/** The same evidence as one small line, for a card in one column: a label, a figure, a picture. */
export function PlainPreview({ data }: { data: CardEvidenceData }) {
  switch (data.kind) {
    case "chart": {
      const values = trendOf(data);
      return (
        <PreviewLine label={data.widget.title || "Last 7 days"} wide>
          {values ? (
            <Trend
              data={values}
              // From zero, and a day with no reading is a gap: never a zero.
              domain={{ min: 0, max: Math.max(...values.map((value) => value ?? 0)) }}
              accent="var(--ds-chart-1)"
              height={32}
            />
          ) : (
            <p className="text-ui text-fg-muted">Open it to see the numbers.</p>
          )}
        </PreviewLine>
      );
    }
    case "alert":
      return <PreviewLine label="The rule" text={data.rule} />;
    case "run":
      return (
        <PreviewLine label="The run" figure={formatDuration(data.run.durationMs)}>
          <div aria-hidden className="flex flex-col gap-1">
            {data.steps.slice(0, 4).map((step) => (
              <Bar key={step.id} step={step} className="h-1.5" />
            ))}
          </div>
        </PreviewLine>
      );
    case "runs": {
      const failed = data.runs.filter((run) => run.failed).length;
      return (
        <PreviewLine
          label={failed > 0 ? `${failed} of them failed` : "None of them failed"}
          figure={`${data.runs.length} ${data.runs.length === 1 ? "run" : "runs"}`}
        />
      );
    }
    case "eval":
      return (
        <PreviewLine
          label={passedOf(data)}
          figure={
            <>
              {data.counts.pass}
              <Total>{totalOf(data)}</Total>
            </>
          }
        />
      );
    case "fix":
      return (
        <PreviewLine
          label={data.title}
          text={data.lines?.find(({ type }) => type === "add")?.text ?? data.changes[0] ?? ""}
        />
      );
  }
}

/** The result of an eval: how many cases pass, over what each scorer said. */
export function PlainEval({ data }: { data: Data<"eval"> }) {
  const total = totalOf(data);
  const { pass, invalid } = data.counts;
  return (
    <div className={"flex h-full flex-col gap-5"}>
      <div className="flex flex-col gap-2.5">
        <p className="text-xs text-fg-subtle">
          {passedOf(data)}
          {data.running ? " so far" : ""}
        </p>
        <p className="numeral-lg text-fg">
          {pass}
          <Total>{total}</Total>
        </p>
        <span aria-hidden className="flex h-1.5 overflow-clip rounded-full bg-mark-track">
          <span
            className="rounded-full bg-success"
            style={{ width: `${total > 0 ? (pass / total) * 100 : 0}%` }}
          />
        </span>
        {invalid > 0 ? (
          <p className="text-xs text-fg-subtle">{invalid} more gave no valid result</p>
        ) : null}
      </div>
      {data.scorers.length > 0 ? (
        <ul aria-label="Scorers" className="flex flex-col divide-y divide-line">
          {data.scorers.slice(0, invalid > 0 ? 2 : 3).map((scorer) => (
            <li key={scorer.name} className="flex h-9 items-center gap-3 text-ui">
              <span className="min-w-0 flex-1 truncate text-fg-muted">{scorer.name}</span>
              <span className="shrink-0 text-fg tabular-nums">
                {scorer.rated > 0 ? `${scorer.pass} of ${scorer.rated}` : "Not scored"}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Total({ children }: { children: ReactNode }) {
  return <span className="font-sans text-sm text-fg-subtle"> / {children}</span>;
}

function totalOf({ counts }: Data<"eval">): number {
  return counts.pass + counts.fail;
}

/** What the counts are of: an eval can try each case more than once. */
function passedOf({ unit }: Data<"eval">): string {
  return unit === "trial" ? "Trials passed" : "Cases passed";
}

/** The first series of a chart over time, for the small picture; null for any other chart. */
function trendOf(data: Data<"chart">): (number | null)[] | null {
  const values = overTime(data)?.result.series[0]?.values ?? [];
  return values.length > 1 && values.some((value) => (value ?? 0) > 0) ? values : null;
}
