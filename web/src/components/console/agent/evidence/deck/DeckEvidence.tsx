"use client";

import { cn } from "@ratel/design-system/cn";
import { Skeleton } from "@ratel/design-system/states";
import Link from "next/link";
import type { ReactNode } from "react";
import { acceptLine } from "@/lib/views/home/card-evidence";
import { AgentCardDetails, hasMore } from "../../AgentCardDetails";
import type { CardEvidenceProps } from "../CardEvidence";
import { factOf, linkOf, titleOf } from "../words";
import { ReadBody } from "./bodies";
import { FactsEvidence, Reason } from "./FactsEvidence";
import { FixEvidence } from "./FixEvidence";
import { EvidenceFrame, TEXT } from "./frame";

/**
 * The evidence of a card in the deck (`cardDeck`): what `CardEvidence` shows beside a plain card,
 * with large type and charts, on the ground of the page. The plan, the read and the words are the
 * same in both looks.
 */

const ACTION =
  "relative shrink-0 rounded-sm font-medium text-fg outline-none after:absolute after:-inset-2 hover:underline focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-app";

export function DeckEvidence(props: CardEvidenceProps) {
  const { id, projectId, card, view, details, onDetails, updating } = props;
  const { preview = false, cut = false, titleCut = false } = props;
  const { plan, read } = view;
  const data = read?.state === "read" ? read.data : null;
  const more = cut || titleCut || hasMore(card, plan);
  const link = preview ? null : linkOf(projectId, data);
  const line = acceptLine(card, "deck");
  return (
    <EvidenceFrame
      title={plan.body.kind === "fix" ? "What changes" : titleOf(plan, data)}
      // The number of an alert says its days itself.
      fact={details || data?.kind === "alert" ? null : factOf(data)}
      className={cn(
        "transition-opacity duration-200",
        // In a split card (the floating agent) it stands in a surface, not on the page.
        "in-data-split-evidence:py-6",
        updating && "opacity-40",
      )}
      aria-busy={read?.state === "reading" || updating || undefined}
      data-card-evidence={plan.body.kind}
      footer={
        line || more || link ? (
          <>
            {line ? <p className="line-clamp-2 min-w-52 flex-1 text-pretty">{line}</p> : null}
            {link ? (
              <Link href={link.href} className={ACTION}>
                {link.label}
              </Link>
            ) : null}
            {more ? (
              <button
                type="button"
                aria-expanded={details}
                aria-controls={id}
                className={ACTION}
                onClick={() => onDetails(!details)}
                data-card-toggle
              >
                {details ? "Back" : "Details"}
              </button>
            ) : null}
          </>
        ) : null
      }
    >
      {details ? (
        <section
          aria-label={`Details of ${card.title}`}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls takes the keyboard.
          tabIndex={0}
          data-card-scroll
          className="max-h-120 min-h-0 flex-1 touch-auto overflow-y-auto rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-focus @min-[540px]/evidence:max-h-none"
        >
          <AgentCardDetails
            id={id}
            projectId={projectId}
            card={card}
            preview={preview}
            title={titleCut}
            summary={cut}
          />
        </section>
      ) : (
        <>
          <Body {...props} />
          <FactsUnder {...props} />
        </>
      )}
    </EvidenceFrame>
  );
}

function Body({ projectId, card, view }: CardEvidenceProps): ReactNode {
  const { plan, read } = view;
  const data = read?.state === "read" ? read.data : null;
  if (plan.body.kind === "fix") {
    return (
      <FixEvidence
        change={data?.kind === "fix" ? data : null}
        reading={read?.state === "reading"}
        fix={card.fix}
      />
    );
  }
  if (data) return <ReadBody projectId={projectId} data={data} facts={plan.facts} />;
  if (plan.reads) {
    const { kind } = plan.body;
    return kind === "chart" || kind === "alert" ? <ReadingChart /> : <ReadingRows />;
  }
  switch (plan.body.kind) {
    case "facts":
      return <FactsEvidence facts={plan.facts} why={card.why} />;
    case "change":
      return <FactsEvidence facts={plan.body.rows} why={card.why} />;
    case "reason":
      return <Reason text={card.why ?? ""} />;
    default:
      return (
        <p className={cn("text-fg-subtle", TEXT)}>
          {view.elsewhere
            ? "The console draws this from the project's data."
            : "This cannot be read now. Try again later."}
        </p>
      );
  }
}

/** What the card found itself, on one line under a body that has its own drawing. */
function FactsUnder({ view: { plan, read } }: CardEvidenceProps): ReactNode {
  const data = read?.state === "read" ? read.data : null;
  // An alert with no chart shows them as rows.
  if (!plan.reads || plan.facts.length === 0 || (data?.kind === "alert" && !data.chart))
    return null;
  return (
    <ul aria-label="Facts" className="mt-4 flex shrink-0 flex-wrap gap-x-6 gap-y-1 text-ui">
      {plan.facts.map((fact) => (
        <li key={JSON.stringify(fact)} className="text-fg-subtle [overflow-wrap:anywhere]">
          {fact.label}
          {fact.value ? <span className="ml-2 font-medium text-fg">{fact.value}</span> : null}
        </li>
      ))}
    </ul>
  );
}

/** The places of the number, its note and the chart. */
function ReadingChart() {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <ReadingHero />
      <Skeleton className="h-65 w-full @min-[540px]/evidence:h-auto @min-[540px]/evidence:flex-1" />
    </div>
  );
}

/** The places of the number, its note and five rows. */
function ReadingRows() {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6">
      <ReadingHero />
      <div className="flex flex-col divide-y divide-line">
        {["w-3/5", "w-4/5", "w-2/5", "w-3/4", "w-1/2"].map((width) => (
          <div key={width} className="flex h-13 items-center">
            <Skeleton className={cn("h-3.5", width)} />
          </div>
        ))}
      </div>
    </div>
  );
}

function ReadingHero() {
  return (
    <div className="flex h-16 shrink-0 items-center gap-4.5">
      <Skeleton className="h-14 w-32" />
      <div className="flex flex-col gap-2">
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="h-3.5 w-40" />
      </div>
    </div>
  );
}
