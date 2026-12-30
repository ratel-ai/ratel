import { Badge, StatusDot, type Tone } from "@ratel/design-system/badge";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import { Play } from "lucide-react";
import Link from "next/link";
import type { CaseStatus, Verdict } from "@/lib/views/evals/domain/compare";
import type {
  ComparedFigures,
  RunComparisonModel,
  SideCount,
} from "@/lib/views/evals/run-comparison";

const VERDICT: Record<Verdict, { label: string; tone: Tone }> = {
  regressed: { label: "Regressed", tone: "danger" },
  improved: { label: "Improved", tone: "success" },
  unchanged: { label: "Unchanged", tone: "neutral" },
  inconclusive: { label: "Inconclusive", tone: "warning" },
};
const STATUS: Record<CaseStatus, { label: string; tone: "success" | "danger" | "warning" }> = {
  pass: { label: "Pass", tone: "success" },
  fail: { label: "Fail", tone: "danger" },
  invalid: { label: "Invalid", tone: "warning" },
};

/**
 * This run against another run of the eval (`?against=<run>`): the verdict, the passing rows of
 * each run, the cost and the time of one run of the agent, and the rows that changed. Names, statuses
 * and figures only. With linked repositories on, a
 * button opens the playground at the version and the params of this run.
 */
export function RunComparison({
  comparison,
  playgroundHref,
}: {
  comparison: RunComparisonModel;
  /** Null: linked repositories are off for the project. */
  playgroundHref: string | null;
}) {
  return (
    <Section
      title="Compared with an earlier run"
      description={
        <>
          Against{" "}
          <Link href={comparison.beforeHref} className="text-fg underline-offset-2 hover:underline">
            run {comparison.beforeRunId.slice(0, 8)}
          </Link>
          {comparison.ok ? `. ${comparison.rule}` : null}
        </>
      }
      actions={
        playgroundHref ? (
          <Link href={playgroundHref} className={buttonVariants({ variant: "secondary" })}>
            <Play aria-hidden />
            Open in the playground
          </Link>
        ) : null
      }
    >
      {comparison.ok ? (
        <div className="flex flex-col gap-3 rounded-lg border border-line bg-raised p-4">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-ui">
            <Badge tone={VERDICT[comparison.verdict].tone}>
              {VERDICT[comparison.verdict].label}
            </Badge>
            <Passing label="Before" count={comparison.before} />
            <Passing label="After" count={comparison.after} />
          </div>
          {comparison.figures.map((figures) => (
            <Figures key={figures.variant ?? "run"} figures={figures} />
          ))}
          {comparison.figures.some((figures) => "cost" in figures) ? (
            <p className="text-xs text-fg-subtle">
              One run of the agent is one trial. The change reads only the rows that are in both
              runs.
            </p>
          ) : null}
          {comparison.excludedMessage ? (
            <Callout tone="warning">{comparison.excludedMessage}</Callout>
          ) : null}
          {comparison.changed.length === 0 ? (
            <p className="text-ui text-fg-muted">No row changed.</p>
          ) : (
            <table className="w-full border-collapse text-ui">
              <caption className="sr-only">The rows that changed between the two runs</caption>
              <thead>
                <tr className="border-b border-line text-xs text-fg-subtle">
                  <th scope="col" className="py-1.5 pr-3 text-left font-medium">
                    Row
                  </th>
                  <th scope="col" className="px-3 py-1.5 text-left font-medium">
                    Before
                  </th>
                  <th scope="col" className="px-3 py-1.5 text-left font-medium">
                    After
                  </th>
                </tr>
              </thead>
              <tbody>
                {comparison.changed.map((row) => (
                  <tr key={row.name} className="border-b border-line last:border-b-0">
                    <td className="py-1.5 pr-3 font-medium text-fg">{row.name}</td>
                    <td className="px-3 py-1.5">
                      <Status status={row.before} />
                    </td>
                    <td className="px-3 py-1.5">
                      <Status status={row.after} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <Callout tone="info">{comparison.message}</Callout>
      )}
    </Section>
  );
}

function Passing({ label, count }: { label: string; count: SideCount }) {
  return (
    <span className="text-fg-muted">
      {label}:{" "}
      <span className="text-fg tabular-nums">
        {count.pass} of {count.cases}
      </span>{" "}
      rows pass
    </span>
  );
}

/** Before → after, in the words of the pull request comment. */
function Figures({ figures }: { figures: ComparedFigures }) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-ui text-fg-muted">
      {figures.label ? <code className="font-mono text-xs text-fg">{figures.label}</code> : null}
      {"missing" in figures ? (
        <span>{figures.missing}</span>
      ) : (
        <>
          <span>
            Mean cost of one run: <span className="text-fg tabular-nums">{figures.cost}</span>
          </span>
          <span>
            Median time of one run: <span className="text-fg tabular-nums">{figures.time}</span>
          </span>
        </>
      )}
    </div>
  );
}

function Status({ status }: { status: CaseStatus | null }) {
  if (status === null) return <span className="text-fg-faint">Not in the run</span>;
  return <StatusDot tone={STATUS[status].tone} label={STATUS[status].label} className="text-xs" />;
}
