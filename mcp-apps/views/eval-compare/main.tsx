import { Badge, StatusDot } from "@ratel/design-system/badge";
import { StatRow } from "@ratel/design-system/stat-row";
import { Callout, EmptyState } from "@ratel/design-system/states";
import { Equal } from "lucide-react";
import { percent, points } from "@/lib/views/evals/score-chart";
import { useRatelView } from "../../shell/bridge";
import { mountView } from "../../shell/mount";
import type { ToolSuccess } from "../../shell/state";
import { ViewFrame } from "../../shell/view-frame";
import view from "./bindings";
import {
  type CaseSide,
  type ComparedCase,
  type CompareModel,
  GROUPS,
  passOf,
  readComparison,
} from "./model";

const VERDICT = {
  regressed: { label: "Regressed", tone: "danger" },
  improved: { label: "Improved", tone: "success" },
  unchanged: { label: "Unchanged", tone: "neutral" },
  inconclusive: { label: "Inconclusive", tone: "warning" },
} as const;

const STATUS = {
  pass: { label: "Pass", tone: "success" },
  fail: { label: "Fail", tone: "danger" },
  invalid: { label: "Invalid", tone: "warning" },
} as const;

function Side({ side, withheld }: { side: CaseSide | null; withheld: boolean }) {
  if (!side) return <span className="text-fg-faint">Not in this run</span>;
  const status = STATUS[side.status];
  return (
    <span className="flex flex-col gap-1">
      <StatusDot
        tone={status.tone}
        label={`${status.label} · ${side.counts.pass}/${side.counts.pass + side.counts.fail + side.counts.invalid}`}
        className="text-xs"
      />
      {side.output ? (
        <span className="line-clamp-3 break-words text-fg-muted">{side.output}</span>
      ) : (
        <span className="text-fg-faint">{withheld ? "Captured text is off" : "No output"}</span>
      )}
    </span>
  );
}

function CaseGroup({
  title,
  tone,
  rows,
  withheld,
}: {
  title: string;
  tone: "danger" | "success" | "info" | "neutral" | "warning";
  rows: ComparedCase[];
  withheld: boolean;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="flex items-center gap-2 text-sm font-medium text-fg">
        {title}
        <Badge tone={tone}>{rows.length}</Badge>
      </h3>
      <div className="overflow-x-auto rounded-lg border border-line bg-raised">
        <table className="w-full table-fixed border-collapse text-ui">
          <caption className="sr-only">{title}</caption>
          <thead>
            <tr className="border-b border-line text-xs text-fg-subtle">
              <th scope="col" className="w-1/4 px-3 py-2 text-left font-medium">
                Case
              </th>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                Baseline
              </th>
              <th scope="col" className="border-l border-line px-3 py-2 text-left font-medium">
                This run
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.caseId} className="border-b border-line align-top last:border-b-0">
                <td className="px-3 py-2 font-medium text-fg">{row.name}</td>
                <td className="px-3 py-2">
                  <Side side={row.baseline} withheld={withheld} />
                </td>
                <td className="border-l border-line px-3 py-2">
                  <Side side={row.candidate} withheld={withheld} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Scorers({ model }: { model: CompareModel }) {
  if (model.scorers.length === 0) return null;
  const evals = new Set(model.scorers.map(({ evalName }) => evalName)).size;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium text-fg">Scorers</h3>
      <div className="overflow-x-auto rounded-lg border border-line bg-raised">
        <table className="w-full border-collapse text-ui">
          <caption className="sr-only">Each scorer in the baseline and in this run</caption>
          <thead>
            <tr className="border-b border-line text-xs text-fg-subtle">
              <th scope="col" className="px-3 py-2 text-left font-medium">
                Scorer
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Baseline
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                This run
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Change
              </th>
            </tr>
          </thead>
          <tbody>
            {model.scorers.map((scorer) => (
              <tr
                key={`${scorer.evalName}:${scorer.name}`}
                className="border-b border-line last:border-b-0"
              >
                <td className="px-3 py-2 text-fg">
                  {scorer.name}
                  {scorer.gating ? "" : " (scores only)"}
                  {evals > 1 ? (
                    <span className="block text-xs text-fg-subtle">{scorer.evalName}</span>
                  ) : null}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-fg-muted">
                  {passOf(scorer.baseline)}
                  <span className="ml-2 text-fg-subtle">
                    {scorer.baseline ? percent(scorer.baseline.passRate) : ""}
                  </span>
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-fg">
                  {passOf(scorer.candidate)}
                  <span className="ml-2 text-fg-subtle">{percent(scorer.candidate.passRate)}</span>
                </td>
                <td
                  className={`px-3 py-2 text-right tabular-nums ${
                    scorer.delta === null || Math.round(scorer.delta * 100) === 0
                      ? "text-fg-muted"
                      : scorer.delta < 0
                        ? "text-danger"
                        : "text-success"
                  }`}
                >
                  {scorer.delta === null ? "–" : points(scorer.delta)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Compare({ result }: { result: ToolSuccess }) {
  const model = readComparison(result.data);
  if (!model)
    return (
      <Callout tone="warning" title="Nothing to show">
        The tool answered without the comparison this view expects.
      </Callout>
    );
  const verdict = VERDICT[model.verdict] ?? VERDICT.inconclusive;
  const groups = GROUPS.filter(({ change }) => (model.changed[change]?.length ?? 0) > 0);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-medium text-fg">
          This run against {model.baselinePinned ? "the pinned baseline" : "another run"}
          <Badge tone={verdict.tone}>{verdict.label}</Badge>
        </span>
        <span className="text-xs text-fg-muted">{model.rule}</span>
      </div>
      <StatRow
        stats={[
          { label: "Worse", value: String(model.counts.regressed) },
          { label: "Better", value: String(model.counts.improved) },
          { label: "Unchanged", value: String(model.counts.unchanged) },
          ...(model.counts.other > 0
            ? [{ label: "New, removed or not compared", value: String(model.counts.other) }]
            : []),
        ]}
      />
      {model.excludedMessage ? <Callout tone="warning">{model.excludedMessage}</Callout> : null}
      {model.contentWithheld ? (
        <Callout tone="info">
          The project does not let Ratel read captured text: the cases show no output.
        </Callout>
      ) : null}
      <Scorers model={model} />
      {groups.length === 0 ? (
        <EmptyState
          icon={Equal}
          title="No case changed"
          description="Every case has the same result as in the baseline."
        />
      ) : (
        groups.map((group) => (
          <CaseGroup
            key={group.change}
            title={group.title}
            tone={group.tone}
            rows={model.changed[group.change] ?? []}
            withheld={model.contentWithheld}
          />
        ))
      )}
      {model.unchanged.length > 0 ? (
        <details className="rounded-lg border border-line bg-raised px-3 py-2 text-ui">
          <summary className="cursor-pointer text-sm font-medium text-fg">
            Unchanged <span className="text-fg-muted">({model.unchanged.length})</span>
          </summary>
          <ul className="mt-2 flex flex-col gap-1">
            {model.unchanged.map((row) => (
              <li key={row.caseId} className="flex items-center justify-between gap-3">
                <span className="text-fg">{row.name}</span>
                {row.status ? (
                  <StatusDot
                    tone={STATUS[row.status].tone}
                    label={STATUS[row.status].label}
                    className="text-xs"
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function EvalCompareView() {
  useRatelView();
  return <ViewFrame>{(result) => <Compare result={result} />}</ViewFrame>;
}

mountView({ name: "eval-compare", bindings: view.bindings }, <EvalCompareView />);
