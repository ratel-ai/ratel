import { cn } from "@ratel/design-system/cn";
import type { CSSProperties } from "react";
import type { EvidencePlan } from "@/lib/views/home/card-evidence";
import { factFigure } from "@/lib/views/home/evidence-reading";
import { LINE_TEXT, PARAGRAPH, Swell } from "./frame";

/** The evidence that the card holds itself: its facts, the values of its call, or its reason. */

type Fact = EvidencePlan["facts"][number];

/** With this many facts or fewer, the reason of the card has room under them. */
const FEW = 3;

export function FactsEvidence({ facts, why }: { facts: readonly Fact[]; why: string | null }) {
  // One or two short figures are the whole evidence: they stand as large as the number of a chart.
  const large = facts.length <= 2 && facts.every(({ value }) => value && factFigure(value));
  const reason = why && facts.length <= FEW ? why : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-8">
      {large ? <LargeFacts facts={facts} /> : <FactRows facts={facts} />}
      {reason ? (
        <div className="flex min-h-0 flex-col gap-7 @min-[540px]/evidence:mt-auto @min-[540px]/evidence:pb-3">
          <Swell />
          <Reason text={reason} />
        </div>
      ) : null}
    </div>
  );
}

export function Reason({ text }: { text: string }) {
  return (
    <p
      className={cn(
        "line-clamp-9 max-w-[36em] text-pretty whitespace-pre-line text-fg [overflow-wrap:anywhere]",
        PARAGRAPH,
      )}
    >
      {text}
    </p>
  );
}

/** What it is, then its value. The rows share the height that there is. */
export function FactRows({ facts }: { facts: readonly Fact[] }) {
  return (
    <dl
      className="-mt-2 flex min-h-0 flex-initial flex-col divide-y divide-line @min-[540px]/evidence:grow @min-[540px]/evidence:[max-height:calc(var(--rows)*96px)]"
      style={{ "--rows": facts.length } as CSSProperties}
    >
      {facts.map((fact) => (
        <div
          key={JSON.stringify(fact)}
          className={cn(
            "flex min-h-13 flex-1 items-center justify-between gap-x-8 gap-y-0.5 py-2.5",
            // Two long texts stand one under the other in a narrow place.
            (fact.value?.length ?? 0) > 18 &&
              "@max-[540px]/evidence:flex-col @max-[540px]/evidence:items-start @max-[540px]/evidence:justify-center",
            LINE_TEXT,
          )}
        >
          <dt className="line-clamp-2 min-w-0 text-fg-muted [overflow-wrap:anywhere]">
            {fact.label}
          </dt>
          {fact.value ? <Value text={fact.value} /> : null}
        </div>
      ))}
    </dl>
  );
}

function Value({ text }: { text: string }) {
  const figure = factFigure(text);
  if (!figure) {
    return (
      <dd className="line-clamp-2 min-w-0 max-w-full shrink-0 font-medium text-pretty text-fg [overflow-wrap:anywhere] @min-[540px]/evidence:max-w-[58%] @min-[540px]/evidence:text-right">
        {text}
      </dd>
    );
  }
  return (
    <dd className="shrink-0 whitespace-nowrap text-fg">
      <span className="font-pixel text-2xl leading-7">{figure.value}</span>
      {figure.unit ? <span className="ml-1.5 text-fg-subtle">{figure.unit}</span> : null}
    </dd>
  );
}

function LargeFacts({ facts }: { facts: readonly Fact[] }) {
  return (
    <dl className="grid shrink-0 gap-x-8 gap-y-7 @min-[540px]/evidence:grid-cols-2">
      {facts.map((fact) => {
        const figure = factFigure(fact.value ?? "");
        return (
          <div key={JSON.stringify(fact)} className="flex min-w-0 flex-col-reverse gap-2">
            <dt className={cn("line-clamp-2 text-pretty text-fg-muted", LINE_TEXT)}>
              {fact.label}
            </dt>
            <dd className="-ml-1 whitespace-nowrap text-fg">
              <span
                className={cn(
                  "font-pixel leading-16 tracking-[-0.03em]",
                  (figure?.value.length ?? 0) > 5 ? "text-[52px]" : "text-[72px]",
                )}
              >
                {figure?.value}
              </span>
              {figure?.unit ? (
                <span className="ml-2 text-[26px] leading-none font-medium tracking-[-0.03em] text-fg-subtle">
                  {figure.unit}
                </span>
              ) : null}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
