"use client";

import { cn } from "@ratel/design-system/cn";
import { Skeleton } from "@ratel/design-system/states";
import Link from "next/link";
import type { ReactNode } from "react";
import { acceptLine } from "@/lib/views/home/card-evidence";
import { AgentCardDetails, hasMore } from "../../AgentCardDetails";
import type { CardEvidenceProps } from "../CardEvidence";
import { factOf, linkOf, titleOf } from "../words";
import { AlertEvidence, ChartEvidence } from "./ChartEvidence";
import { FixEvidence } from "./FixEvidence";
import { EvidenceFrame } from "./frame";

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
  const line = acceptLine(card) ?? link?.note;
  return (
    <EvidenceFrame
      title={plan.body.kind === "fix" ? "What changes" : titleOf(plan, data)}
      // The number of an alert says its days itself.
      fact={details || data?.kind === "alert" ? null : factOf(data)}
      className={cn("transition-opacity duration-200", updating && "opacity-40")}
      aria-busy={read?.state === "reading" || updating || undefined}
      data-card-evidence={plan.body.kind}
      footer={
        line || more || link ? (
          <>
            {line ? <p className="line-clamp-2 min-w-0 flex-1 text-pretty">{line}</p> : null}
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
        <Body {...props} />
      )}
    </EvidenceFrame>
  );
}

function Body({ projectId, card, view }: CardEvidenceProps): ReactNode {
  const { plan, read, reader } = view;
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
  if (data?.kind === "chart") return <ChartEvidence projectId={projectId} data={data} />;
  if (data?.kind === "alert") return <AlertEvidence data={data} />;
  if (data && reader) return <reader.reader.Body projectId={projectId} data={data} />;
  return <ReadingChart />;
}

/** The places of the number, its note and the chart. */
function ReadingChart() {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex h-16 items-center gap-4.5">
        <Skeleton className="h-14 w-32" />
        <div className="flex flex-col gap-2">
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="h-3.5 w-40" />
        </div>
      </div>
      <Skeleton className="h-65 w-full @min-[540px]/evidence:h-auto @min-[540px]/evidence:flex-1" />
    </div>
  );
}
