import { Badge } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import type { ReactNode } from "react";
import type {
  Decision,
  DecisionItem,
  DecisionOutcome,
  DecisionVerdict,
} from "@/lib/ingest/decisions/decision";
import { decisionResult } from "@/lib/ingest/decisions/words";
import { formatStepTime, type TrackSegment } from "@/lib/views/session-chat/model";
import { DECISION_NOTE_TEXT, decisionWhen } from "@/lib/views/session-replay/decision-words";

/**
 * A decision in the side panel: what came in and what happened to it, how it ended, and how its
 * position was chosen when the trace gives no time. A number that the trace does not have reads
 * "Not sent", never 0. The unsure items are shown inside the kept ones.
 */

const OUTCOME: Record<DecisionOutcome, { label: string; tone: "success" | "neutral" | "warning" }> =
  {
    applied: { label: "Applied", tone: "success" },
    skipped: { label: "Skipped", tone: "neutral" },
    timeout: { label: "Timed out", tone: "warning" },
    error: { label: "Failed", tone: "warning" },
  };

const VERDICT: Record<DecisionVerdict, { label: string; className: string }> = {
  keep: { label: "Kept", className: "bg-chart-1" },
  unsure: { label: "Kept, unsure", className: "bg-chart-1/40" },
  remove: { label: "Removed", className: "bg-fg-faint" },
};

export function DecisionStep({ segment }: { segment: TrackSegment }) {
  if (!segment.decision) return null;
  const { decision, timing, placed } = segment.decision;
  const when = decisionWhen(timing, placed);
  return (
    <div data-decision-step className="flex flex-col gap-4">
      <p data-decision-result className="text-sm text-fg">
        {decisionResult(decision)}
      </p>
      <Counts decision={decision} />
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-ui">
        <Fact label="Result">
          {decision.outcome ? (
            <Badge tone={OUTCOME[decision.outcome].tone}>{OUTCOME[decision.outcome].label}</Badge>
          ) : (
            <NotSent />
          )}
        </Fact>
        <Fact label="Took">
          {timing.durationMs === null ? <NotSent /> : formatStepTime(timing.durationMs)}
        </Fact>
        {decision.threshold !== null ? <Fact label="Cut-off">{decision.threshold}</Fact> : null}
        {decision.model ? <Fact label="Model">{decision.model}</Fact> : null}
      </dl>
      {when ? (
        <p data-decision-when className="text-ui text-fg-muted">
          {when}
        </p>
      ) : null}
      {decision.notes.map((note) => (
        <p key={note} data-decision-note={note} className="text-ui text-fg-muted">
          {DECISION_NOTE_TEXT[note]}
        </p>
      ))}
      <Items items={decision.items} input={decision.input} />
    </div>
  );
}

function Counts({ decision }: { decision: Decision }) {
  const { input, kept, removed, unsure } = decision;
  if (input === null && kept === null && removed === null && unsure === null) return null;
  const sure = kept === null ? 0 : Math.max(0, kept - (unsure ?? 0));
  const parts = [
    { verdict: "keep", value: sure },
    { verdict: "unsure", value: kept === null ? 0 : Math.min(unsure ?? 0, kept) },
    { verdict: "remove", value: removed ?? 0 },
  ] as const;
  // A bar is a whole: it needs both sides of the decision.
  const whole = kept !== null && removed !== null && kept + removed > 0;
  return (
    <section data-decision-counts aria-label="What happened to the items">
      {whole ? (
        <div aria-hidden className="mb-3 flex h-2 gap-px overflow-hidden rounded-full">
          {parts
            .filter((part) => part.value > 0)
            .map((part) => (
              <span
                key={part.verdict}
                className={VERDICT[part.verdict].className}
                style={{ flexGrow: part.value, flexBasis: 0 }}
              />
            ))}
        </div>
      ) : null}
      <dl className="flex flex-col gap-1.5 text-ui">
        <Count label="Came in" value={input} />
        <Count label="Removed" value={removed} mark={VERDICT.remove.className} />
        <Count label="Kept" value={kept} mark={VERDICT.keep.className} />
        {unsure !== null ? (
          <Count
            label={kept === null ? "Unsure" : "of these, unsure"}
            value={unsure}
            mark={VERDICT.unsure.className}
            inside={kept !== null}
          />
        ) : null}
      </dl>
    </section>
  );
}

function Count({
  label,
  value,
  mark,
  inside = false,
}: {
  label: string;
  value: number | null;
  mark?: string;
  inside?: boolean;
}) {
  return (
    <div className={cn("flex items-center gap-2", inside && "pl-4")}>
      <dt className="flex flex-1 items-center gap-2 text-fg-muted">
        <span aria-hidden className={cn("size-2 rounded-sm", mark)} />
        {label}
      </dt>
      <dd className="tabular-nums text-fg">
        {value === null ? <NotSent /> : value.toLocaleString("en-US")}
      </dd>
    </div>
  );
}

function Items({ items, input }: { items: readonly DecisionItem[]; input: number | null }) {
  if (items.length === 0)
    return input ? (
      <p className="text-ui text-fg-subtle">The trace has the counts, and not each item.</p>
    ) : null;
  return (
    <section data-decision-items>
      <h3 className="mb-2 text-ui font-medium text-fg">
        Each item{" "}
        {input !== null && items.length < input ? (
          <span className="font-normal text-fg-subtle">
            · {items.length} of {input.toLocaleString("en-US")} sent
          </span>
        ) : null}
      </h3>
      <table className="w-full text-ui">
        <thead className="text-left text-xs text-fg-subtle">
          <tr>
            <th className="pb-1 font-normal">Item</th>
            <th className="pb-1 font-normal">Result</th>
            <th className="pb-1 text-right font-normal">Probability</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, i) => (
            <tr key={`${item.id}-${i}`} className="border-t border-line">
              <td
                className="max-w-40 truncate py-1.5 pr-3 font-mono text-xs text-fg"
                title={item.id}
              >
                {item.id}
              </td>
              <td className="py-1.5 pr-3 text-fg">
                {item.verdict ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden
                      className={cn("size-2 rounded-sm", VERDICT[item.verdict].className)}
                    />
                    {VERDICT[item.verdict].label}
                  </span>
                ) : (
                  <NotSent />
                )}
              </td>
              <td className="py-1.5 text-right tabular-nums text-fg">
                {item.probability === null ? <NotSent /> : item.probability.toFixed(2)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-fg-subtle">{label}</dt>
      <dd className="tabular-nums text-fg">{children}</dd>
    </>
  );
}

function NotSent() {
  return <span className="text-fg-subtle">Not sent</span>;
}
