"use client";

import { cn } from "@ratel/design-system/cn";
import { SplitCardEvidence } from "@ratel/design-system/split-card";
import { Skeleton } from "@ratel/design-system/states";
import {
  Activity,
  BellRing,
  ChartLine,
  FlaskConical,
  GitCompare,
  List,
  type LucideIcon,
  MessageSquareText,
  SlidersHorizontal,
} from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { fixHref } from "@/lib/views/fixes/href";
import {
  acceptLine,
  type CardEvidenceData,
  cardEvidence,
  type EvidenceBody as EvidenceBodyKind,
  type EvidencePlan,
} from "@/lib/views/home/card-evidence";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { relativeTimeLabel } from "@/lib/views/intents/adaptive-view";
import { traceHref } from "@/lib/views/scorers/paths";
import { AgentCardDetails, hasMore } from "../AgentCardDetails";
import { useCardLook } from "../CardLook";
import { FixCardFace } from "../FixCardFace";
import { FixCases } from "./FixCases";
import { ChangedLines, FactRows, PreviewLine, useEvidenceRoom } from "./parts";
import { type EvidenceRead, useCardEvidence } from "./reader";

/**
 * The right half of a card of the agent: the first thing of `cardEvidence`, a line for what Accept
 * does, and Details, which puts all that the card holds in the body's place. What is read from the
 * project comes after the message: a skeleton of the same height holds its place, and a read that
 * fails leaves what the card says itself.
 */

/** The facts under the rule of an alert with no chart. */
const FACTS_IN_PLACE = 3;

const FOOTER_ACTION =
  "shrink-0 rounded-sm font-medium text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus";

const ICON: Record<EvidenceBodyKind["kind"], LucideIcon> = {
  chart: ChartLine,
  fix: GitCompare,
  run: Activity,
  runs: Activity,
  eval: FlaskConical,
  alert: BellRing,
  facts: List,
  reason: MessageSquareText,
  change: SlidersHorizontal,
  unread: List,
};

export type CardEvidenceView = {
  plan: EvidencePlan;
  /** The evidence needs the project's data, and this surface has no reader of it. */
  elsewhere?: boolean;
  read: EvidenceRead | null;
  reader: ReturnType<typeof useCardEvidence>;
  /** The read failed: what shows in its place keeps the height of its skeleton. */
  held?: boolean;
};

/** What a card shows beside its message; null for a card with only text. */
export function useEvidenceView(
  card: NeedsYouCard,
  {
    wanted,
    preview,
  }: {
    /** The card is in front, or next: one further back reads nothing yet. */
    wanted: boolean;
    /** A card that is not made yet: it never reads. */
    preview: boolean;
  },
): CardEvidenceView | null {
  const look = useCardLook();
  const first = cardEvidence(card, { look });
  const reads = first?.reads ?? false;
  const found = useCardEvidence(card.id, card.updatedAt, wanted && reads && !preview);
  const reader = preview ? null : found;
  if (!first) return null;
  if (!reads) return { plan: first, read: null, reader: null };
  // No reader here, or nothing came back: the card's own words.
  const failed = reader === null || reader.read.state === "failed";
  // A fix whose text could not be read still has its figures on the card.
  if (failed && !(first.body.kind === "fix" && card.fix)) {
    const plan = cardEvidence(card, { read: "failed", look });
    return plan
      ? { plan, read: null, reader: null, elsewhere: reader === null, held: reader !== null }
      : null;
  }
  return { plan: first, read: reader?.read ?? { state: "failed" }, reader };
}

export function CardEvidence({
  id,
  projectId,
  card,
  view,
  details,
  onDetails,
  preview = false,
  updating = false,
  cut = false,
  titleCut = false,
}: {
  /** The id of the details, for the button that opens them. */
  id: string;
  projectId: string;
  card: NeedsYouCard;
  view: CardEvidenceView;
  details: boolean;
  onDetails: (open: boolean) => void;
  /** A card that is not made yet: nothing links anywhere. */
  preview?: boolean;
  /** The agent makes the card's next version: this evidence is about to change. */
  updating?: boolean;
  /** The message does not fit its lines: the details have all of it. */
  cut?: boolean;
  /** The title does not fit its lines. */
  titleCut?: boolean;
}) {
  const { plan, read } = view;
  const room = useEvidenceRoom();
  const data = read?.state === "read" ? read.data : null;
  const Icon = ICON[plan.body.kind];
  const line = acceptLine(card);
  const more = cut || titleCut || hasMore(card, plan);
  const link = preview ? null : linkOf(projectId, data);
  return (
    <SplitCardEvidence
      icon={<Icon strokeWidth={1.5} />}
      title={titleOf(plan, data)}
      fact={details ? null : factOf(data)}
      className={cn("transition-opacity duration-200", updating && "opacity-40")}
      aria-busy={read?.state === "reading" || updating || undefined}
      footer={
        line || more || link ? (
          <>
            <p className="line-clamp-2 min-w-0 flex-1 text-pretty">{line ?? link?.note}</p>
            {link ? (
              <Link href={link.href} className={cn(FOOTER_ACTION, more && "mr-2")}>
                {link.label}
              </Link>
            ) : null}
            {more ? (
              <button
                type="button"
                aria-expanded={details}
                aria-controls={id}
                className={FOOTER_ACTION}
                onClick={() => onDetails(!details)}
                data-card-toggle
              >
                {details ? "Back" : "Details"}
              </button>
            ) : null}
          </>
        ) : null
      }
      data-card-evidence={plan.body.kind}
    >
      {details ? (
        // The body's own height: what is longer scrolls, and the card keeps its size.
        <section
          aria-label={`Details of ${card.title}`}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls takes the keyboard.
          tabIndex={0}
          data-card-scroll
          className={cn(
            // It scrolls: a finger or a mouse in it never drags the card.
            "touch-auto overflow-y-auto rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-focus",
            room.body,
          )}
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
        <Body projectId={projectId} card={card} view={view} data={data} />
      )}
    </SplitCardEvidence>
  );
}

/** The evidence as one small line, for a card in one column. */
export function CardEvidencePreview({
  card,
  view: { plan, read, reader },
}: {
  card: NeedsYouCard;
  view: CardEvidenceView;
}) {
  const look = useCardLook();
  const fix = card.fix?.eval;
  // In the deck the picture of the message says it.
  if (look === "plain" && plan.body.kind === "fix" && fix) {
    return (
      <PreviewLine
        label={`${fix.caption} · Cases passed`}
        figure={
          <>
            {fix.before} <span className="font-sans text-base text-fg-subtle">→</span>{" "}
            <span className={fix.after > fix.before ? "text-success" : undefined}>{fix.after}</span>
            <span className="font-sans text-sm text-fg-subtle"> / {fix.total}</span>
          </>
        }
      />
    );
  }
  if (read?.state === "reading") {
    return <Skeleton className="h-13 w-full" />;
  }
  if (read?.state === "read" && reader) {
    const { Preview } = reader.reader;
    return (
      <div className="h-13">
        <Preview data={read.data} />
      </div>
    );
  }
  const [fact] = plan.facts;
  if (plan.body.kind === "facts" && fact) {
    const rest = plan.facts.length + plan.moreFacts - 1;
    return (
      <PreviewLine
        label={rest > 0 ? `${plan.title}, and ${rest} more` : plan.title}
        text={fact.value ? `${fact.label}: ${fact.value}` : fact.label}
      />
    );
  }
  if (plan.body.kind === "change") {
    const [row] = plan.body.rows;
    return <PreviewLine label={plan.title} text={row ? `${row.label}: ${row.value}` : ""} />;
  }
  return <PreviewLine label={plan.title} text={card.why ?? ""} />;
}

function Body({
  projectId,
  card,
  view: { plan, read, reader, elsewhere, held },
  data,
}: {
  projectId: string;
  card: NeedsYouCard;
  view: CardEvidenceView;
  data: CardEvidenceData | null;
}) {
  const plain = useCardLook() === "plain";
  const room = useEvidenceRoom();
  const { body } = plan;
  if (body.kind === "fix") {
    return (
      // In the deck the change takes the room over the test, which keeps its place as the change comes.
      <div className={cn("flex flex-col", plain ? "gap-5" : ["justify-between gap-3", room.held])}>
        {data?.kind === "fix" ? (
          <ChangedLines change={data} />
        ) : read?.state === "reading" ? (
          <Skeleton className={cn("w-full", room.change)} />
        ) : (
          <p className={cn("flex items-center text-ui text-fg-subtle", room.change)}>
            The change cannot be read now. The fix page has it.
          </p>
        )}
        {!plain && card.fix?.eval && card.fix.eval.cells.length > 0 ? (
          <FixCases fix={card.fix} result={card.fix.eval} />
        ) : card.fix ? (
          <FixCardFace fix={card.fix} fixPage={fixHref(projectId, { peek: card.fix.fixId })} />
        ) : null}
        {card.fix ? null : <FactsLine plan={plan} />}
      </div>
    );
  }
  if (plan.reads && reader) {
    const Read = reader.reader.Body;
    const drawn = data ? (
      <Read projectId={projectId} data={data} />
    ) : (
      <Skeleton className="size-full" />
    );
    if (plain) {
      return (
        <div className="flex flex-col gap-4">
          <div className={room.body}>{drawn}</div>
          <FactsLine plan={plan} />
        </div>
      );
    }
    // An alert with no reading yet has room: what the card found takes the place of the chart.
    const quiet =
      data?.kind === "alert" && !data.chart?.result.series.some(({ samples }) => samples > 0);
    return (
      <div className={cn("flex flex-col gap-3", room.body)}>
        <div className={cn("min-h-0", !quiet && "flex-1")}>{drawn}</div>
        {quiet ? (
          <FactRows rows={card.evidence.slice(0, FACTS_IN_PLACE).map(factRow)} />
        ) : (
          <FactsLine plan={plan} />
        )}
      </div>
    );
  }
  const own = <OwnWords card={card} plan={plan} elsewhere={elsewhere} />;
  return held ? <div className={cn("flex flex-col", room.held)}>{own}</div> : own;
}

/** What the card says itself, for a body with nothing to read. */
function OwnWords({
  card,
  plan,
  elsewhere,
}: {
  card: NeedsYouCard;
  plan: EvidencePlan;
  elsewhere?: boolean;
}) {
  const { body } = plan;
  switch (body.kind) {
    case "facts":
      return <FactRows rows={plan.facts.map(factRow)} />;
    case "change":
      return <FactRows rows={body.rows.map((row) => ({ key: row.label, ...row }))} />;
    case "reason":
      return (
        <p className="line-clamp-6 max-w-prose text-[17px] leading-7 text-pretty text-fg [overflow-wrap:anywhere]">
          {card.why}
        </p>
      );
    default:
      return (
        <p className="text-ui text-fg-subtle">
          {elsewhere
            ? "The console draws this from the project's data."
            : "This cannot be read now. Try again later."}
        </p>
      );
  }
}

const factRow = (fact: EvidencePlan["facts"][number]) => ({
  key: JSON.stringify(fact),
  label: fact.label,
  value: fact.value,
});

/** Two facts at most, on one line under a body that has its own drawing. */
function FactsLine({ plan }: { plan: EvidencePlan }): ReactNode {
  if (plan.facts.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-fg-subtle">
      {plan.facts.map((fact) => (
        <li key={JSON.stringify(fact)}>
          {fact.label}
          {fact.value ? <span className="ml-1.5 font-medium text-fg">{fact.value}</span> : null}
        </li>
      ))}
    </ul>
  );
}

/** The page that shows the evidence in full, when the evidence itself has no link to it. */
function linkOf(
  projectId: string,
  data: CardEvidenceData | null,
): { href: string; label: string; note?: string } | null {
  if (data?.kind === "run") {
    const { run, moreSteps } = data;
    return {
      href: traceHref(projectId, run.traceId),
      label: "Open the run",
      ...(moreSteps > 0
        ? { note: `${moreSteps} more ${moreSteps === 1 ? "step" : "steps"} in the run` }
        : {}),
    };
  }
  return data?.kind === "eval" ? { href: data.href, label: "Open the eval run" } : null;
}

/** The name that the project gives the thing, once it is read; the card's own word until then. */
function titleOf(plan: EvidencePlan, data: CardEvidenceData | null): string {
  switch (data?.kind) {
    case "eval":
      return data.name;
    case "fix":
      return data.title;
    case "run":
      return data.run.title;
    case "runs":
      // The runs that are there: the card can name one that is gone.
      return `${data.runs.length} ${data.runs.length === 1 ? "run" : "runs"}`;
    default:
      return plan.title;
  }
}

/** One fact at the right of the title, only from what was read. */
function factOf(data: CardEvidenceData | null): ReactNode {
  switch (data?.kind) {
    case "chart":
      return "Last 7 days";
    case "alert":
      return data.chart ? "Last 7 days" : null;
    case "fix":
      return data.versions;
    case "run":
      return <Ago at={data.run.startedAt} />;
    case "runs": {
      const failed = data.runs.filter((run) => run.failed).length;
      return failed > 0 ? `${failed} failed` : null;
    }
    case "eval":
      return data.running ? "Runs now" : <Ago at={data.at} />;
    default:
      return null;
  }
}

function Ago({ at }: { at: string }) {
  return (
    <time dateTime={at} suppressHydrationWarning>
      {relativeTimeLabel(new Date(at), new Date())}
    </time>
  );
}
