import { Badge, StatusDot } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Panel } from "@ratel/design-system/panel";
import { StatRow } from "@ratel/design-system/stat-row";
import { Callout, EmptyState } from "@ratel/design-system/states";
import { Rows3 } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { percent, points } from "@/lib/views/evals/score-chart";
import { type RatelView, useRatelView } from "../../shell/bridge";
import { fillTemplate, parseDetailConfig } from "../../shell/config";
import { DetailBody } from "../../shell/detail-body";
import { formatValue } from "../../shell/format";
import { mountView } from "../../shell/mount";
import type { ToolFailure, ToolSuccess } from "../../shell/state";
import { DefaultSkeleton, ViewFrame } from "../../shell/view-frame";
import { detailBindings } from "../detail/bindings";
import view from "./bindings";
import { type RunCell, type RunModel, type RunTrial, readRun } from "./model";

const RESULT = {
  pass: { label: "Pass", tone: "success" },
  fail: { label: "Fail", tone: "danger" },
  invalid: { label: "Invalid", tone: "warning" },
} as const;

const RUN_PATH = "/project/{projectId}/evals/{evalId}/runs/{runId}";
const TRIAL_PATH = "/project/{projectId}/evals/{evalId}/runs/{runId}/trials/{trialId}";

const trialBinding = detailBindings.find(({ tool }) => tool === "evals_get_trial");
const trialConfig = trialBinding ? parseDetailConfig(trialBinding.tool, trialBinding.config) : null;

type Opened = { trial: RunTrial; caseName: string };

function TrialPanel({
  ratel,
  model,
  opened,
  onClose,
}: {
  ratel: RatelView;
  model: RunModel;
  opened: Opened | null;
  onClose: () => void;
}) {
  const [answer, setAnswer] = useState<{
    trialId: string;
    result: ToolSuccess | null;
    error: ToolFailure | null;
  } | null>(null);
  const trialId = opened?.trial.trialId ?? null;

  useEffect(() => {
    if (!trialId) return;
    let live = true;
    void ratel.callTool("evals_get_trial", { runId: model.runId, trialId }).then((read) => {
      if (live)
        setAnswer(
          read.ok
            ? { trialId, result: read.value, error: null }
            : { trialId, result: null, error: read.error },
        );
    });
    return () => {
      live = false;
    };
    // Only another trial asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trialId]);

  const current = answer && answer.trialId === trialId ? answer : null;
  const href = trialId ? fillTemplate(TRIAL_PATH, { ...model, trialId }, ratel.state.input) : null;
  return (
    <Panel
      open={opened !== null}
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={opened ? `${opened.caseName} · trial ${opened.trial.index + 1}` : ""}
      subtitle={trialId ?? undefined}
      actions={
        href ? (
          <Button variant="ghost" size="sm" onClick={() => ratel.openInConsole(href)}>
            Open in Ratel
          </Button>
        ) : null
      }
    >
      {!trialConfig ? (
        <Callout tone="info">This view cannot show a trial.</Callout>
      ) : current?.error ? (
        <Callout tone="danger" title="Could not open the trial">
          {current.error.message}
        </Callout>
      ) : current?.result ? (
        <DetailBody config={trialConfig} result={current.result} />
      ) : (
        <DefaultSkeleton />
      )}
    </Panel>
  );
}

function Cell({
  cell,
  scorers,
  onOpen,
}: {
  cell: RunCell;
  scorers: RunModel["scorers"];
  onOpen: (trial: RunTrial) => void;
}) {
  return (
    <>
      <td className="border-l border-line px-3 py-2">
        {cell.output === null ? (
          <span className="text-fg-faint">{cell.counts.open > 0 ? "Running" : "No output"}</span>
        ) : (
          <span className="line-clamp-3 break-words text-fg">{cell.output}</span>
        )}
        <span className="mt-1.5 flex flex-wrap gap-1.5">
          {cell.trials.map((trial) => {
            const result = trial.result ? RESULT[trial.result] : null;
            return (
              <button
                type="button"
                key={trial.trialId}
                onClick={() => onOpen(trial)}
                className="inline-flex cursor-pointer items-center rounded-md border border-line px-1.5 py-0.5 hover:border-line-active"
                title={`Open trial ${trial.index + 1}`}
              >
                <StatusDot
                  tone={result?.tone ?? "info"}
                  label={`${trial.index + 1} ${result?.label ?? "Open"}`}
                  className="text-xs"
                />
              </button>
            );
          })}
        </span>
      </td>
      {scorers.map((scorer) => {
        const score = cell.scorers[scorer.name];
        return (
          <td key={scorer.name} className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
            {score && score.rated > 0 ? (
              <span className={score.pass === score.rated ? "text-fg" : "text-danger"}>
                {score.pass}/{score.rated}
              </span>
            ) : (
              <span className="text-fg-faint">Not scored</span>
            )}
          </td>
        );
      })}
    </>
  );
}

function Grid({ model, onOpen }: { model: RunModel; onOpen: (opened: Opened) => void }) {
  const matrix = model.variants.length > 1;
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-raised">
      <table className="w-full border-collapse text-ui">
        <caption className="sr-only">The cases of the run, with each variant side by side</caption>
        <thead>
          {matrix ? (
            <tr className="border-b border-line">
              <th colSpan={2} className="px-3 py-2" />
              {model.variants.map((variant) => (
                <th
                  key={variant.index}
                  colSpan={model.scorers.length + 1}
                  scope="colgroup"
                  className="border-l border-line px-3 py-2 text-left font-medium text-fg"
                >
                  <span className="flex items-center justify-between gap-3">
                    <code className="truncate font-mono text-xs">{variant.label}</code>
                    <span className="text-xs text-fg-muted tabular-nums">
                      {percent(variant.score)}
                    </span>
                  </span>
                </th>
              ))}
            </tr>
          ) : null}
          <tr className="border-b border-line text-xs text-fg-subtle">
            <th scope="col" className="min-w-48 px-3 py-2 text-left font-medium">
              Case and input
            </th>
            <th scope="col" className="min-w-36 px-3 py-2 text-left font-medium">
              Expected output
            </th>
            {model.variants.map((variant) => (
              <Fragment key={variant.index}>
                <th
                  scope="col"
                  className="min-w-44 border-l border-line px-3 py-2 text-left font-medium"
                >
                  Output and trials
                </th>
                {model.scorers.map((scorer) => (
                  <th
                    key={scorer.name}
                    scope="col"
                    className="max-w-32 px-3 py-2 text-right font-medium"
                  >
                    {scorer.name}
                    {scorer.gating ? "" : " (scores only)"}
                  </th>
                ))}
              </Fragment>
            ))}
          </tr>
        </thead>
        <tbody>
          {model.rows.map((row) => (
            <tr key={row.caseId} className="border-b border-line align-top last:border-b-0">
              <td className="px-3 py-2">
                <span className="block font-medium text-fg">{row.name}</span>
                <code className="line-clamp-3 font-mono text-xs break-all text-fg-muted">
                  {row.input === null ? "Captured text is off" : row.input || "The case is gone."}
                </code>
              </td>
              <td className="px-3 py-2">
                {row.expectedOutput ? (
                  <span className="line-clamp-3 text-fg-muted">{row.expectedOutput}</span>
                ) : (
                  <span className="text-fg-faint">None</span>
                )}
              </td>
              {row.cells.map((cell) => (
                <Cell
                  key={cell.variant}
                  cell={cell}
                  scorers={model.scorers}
                  onOpen={(trial) => onOpen({ trial, caseName: row.name })}
                />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EvalRun({ result, ratel }: { result: ToolSuccess; ratel: RatelView }) {
  // "Check again" on a running run replaces the result the host sent.
  const [fresh, setFresh] = useState<ToolSuccess | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const model = readRun((fresh ?? result).data);
  if (!model)
    return (
      <Callout tone="warning" title="Nothing to show">
        The tool answered without the eval run this view expects.
      </Callout>
    );

  async function checkAgain(runId: string) {
    setChecking(true);
    setCheckError(null);
    const read = await ratel.callTool("evals_get_run", { runId });
    setChecking(false);
    if (read.ok) setFresh(read.value);
    else setCheckError(read.error.message);
  }

  const href = fillTemplate(RUN_PATH, model, ratel.state.input);
  return (
    <div className={opened ? "flex min-h-[34rem] flex-col gap-4" : "flex flex-col gap-4"}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex items-center gap-2 text-sm font-medium text-fg">
            Run of {formatValue(model.at, "date")}
            {model.state === "running" ? (
              <Badge tone="info">Running</Badge>
            ) : (
              <Badge tone="neutral">Completed</Badge>
            )}
            {model.isBaseline ? <Badge tone="accent">Baseline</Badge> : null}
          </span>
          <span className="text-xs text-fg-muted">{model.sandboxName}</span>
        </div>
        {href ? (
          <Button variant="ghost" size="sm" onClick={() => ratel.openInConsole(href)}>
            Open in Ratel
          </Button>
        ) : null}
      </div>
      <StatRow
        stats={[
          { label: "Score", value: percent(model.score) },
          {
            label: "Against the baseline",
            value: model.delta === null ? "–" : points(model.delta),
            hint: model.delta === null ? (model.isBaseline ? "This run" : model.deltaNote) : null,
          },
          { label: "Passed trials", value: String(model.counts.pass) },
          { label: "Failed trials", value: String(model.counts.fail) },
          { label: "Invalid trials", value: String(model.counts.invalid) },
          ...(model.counts.open > 0
            ? [{ label: "Open trials", value: String(model.counts.open) }]
            : []),
        ]}
      />
      {model.state === "running" ? (
        <Callout tone="info" title="Still running">
          <span className="flex flex-wrap items-center gap-3">
            {model.counts.open} trials are not done yet.
            <Button
              variant="secondary"
              size="sm"
              loading={checking}
              onClick={() => void checkAgain(model.runId)}
            >
              Check again
            </Button>
          </span>
          {checkError ? <span className="mt-1 block text-danger">{checkError}</span> : null}
        </Callout>
      ) : null}
      {model.contentWithheld ? (
        <Callout tone="info">
          The project does not let Ratel read captured text: the cases show no input or output.
        </Callout>
      ) : null}
      {(fresh ?? result).truncated ? (
        <p className="text-xs text-fg-subtle">
          Some outputs are cut or left out. A trial shows its full output.
        </p>
      ) : null}
      {model.rows.length === 0 ? (
        <EmptyState icon={Rows3} title="No case" description="This run froze no case." />
      ) : (
        <Grid model={model} onOpen={setOpened} />
      )}
      <TrialPanel ratel={ratel} model={model} opened={opened} onClose={() => setOpened(null)} />
    </div>
  );
}

function EvalRunView() {
  const ratel = useRatelView();
  return <ViewFrame>{(result) => <EvalRun result={result} ratel={ratel} />}</ViewFrame>;
}

mountView({ name: "eval-run", bindings: view.bindings }, <EvalRunView />);
