import Link from "next/link";
import type { ReactNode } from "react";
import { evalHref, runHref } from "@/lib/views/evals/paths";
import { fixHref } from "@/lib/views/fixes/href";
import { callText } from "@/lib/views/home/card-buttons";
import type { EvidencePlan } from "@/lib/views/home/card-evidence";
import type { NeedsYouCard, NeedsYouVisual } from "@/lib/views/home/needs-you";
import { traceHref } from "@/lib/views/scorers/paths";

/**
 * All that a card holds, in the place of its evidence (`Details`), or under the message of a card
 * with no evidence: where it comes from, its whole summary, why it matters, each fact, each
 * reference, and the exact call that its accept runs. No frame of its own.
 */
export function AgentCardDetails({
  id,
  projectId,
  card,
  preview = false,
  title = false,
  summary = true,
}: {
  id: string;
  projectId: string;
  card: NeedsYouCard;
  /** A card that is not made yet: its trace and eval references are words, not links. */
  preview?: boolean;
  /** The whole title too: the message cuts it. */
  title?: boolean;
  /** The whole summary: false when the message beside it shows all of it. */
  summary?: boolean;
}) {
  const origin = originText(card.origin);
  return (
    <div id={id} className="flex flex-col gap-3 text-ui text-fg-muted" data-card-details>
      {title ? <p className="font-medium text-pretty text-fg">{card.title}</p> : null}
      {origin ? <p className="text-fg-subtle">{origin}</p> : null}
      {summary ? <p className="text-pretty whitespace-pre-line text-fg">{card.summary}</p> : null}
      {card.why ? <p className="text-pretty whitespace-pre-line">{card.why}</p> : null}
      {card.evidence.length > 0 ? (
        <ul className="flex flex-col gap-1" aria-label="Evidence">
          {card.evidence.map((item) => (
            <li key={JSON.stringify(item)} className="[overflow-wrap:anywhere]">
              {item.label}
              {item.value ? <span className="font-medium text-fg">: {item.value}</span> : null}
              {item.traceIds?.map((traceId) => (
                <RefLink
                  key={traceId}
                  href={traceHref(projectId, traceId)}
                  preview={preview}
                  className="ml-2 font-mono text-xs text-accent-mark hover:underline"
                >
                  {traceId.slice(0, 8)}
                </RefLink>
              ))}
            </li>
          ))}
        </ul>
      ) : null}
      {card.visual?.length ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {card.visual.map((visual) => (
            <li key={JSON.stringify(visual)}>
              <VisualRef projectId={projectId} visual={visual} preview={preview} />
            </li>
          ))}
        </ul>
      ) : null}
      {card.action ? <ActionDiff action={card.action} /> : null}
    </div>
  );
}

/** Where a card comes from: the member's question, or the routine; null when the agent found it. */
export function originText(origin: NeedsYouCard["origin"]): string | null {
  if (origin?.kind === "request") return `${origin.by ?? "A member"} asked “${origin.text}”`;
  if (origin?.kind === "routine") return `From the routine ${origin.name}`;
  return null;
}

/** The fix a card asks about (RTL-2302): its `fix` visual, when it has one. */
export function cardFixId(card: Pick<NeedsYouCard, "visual">): string | null {
  const visual = card.visual?.find((item) => item.type === "fix");
  return visual?.type === "fix" ? visual.fixId : null;
}

/** Whether the details say more than the card and its evidence (`plan`) show. */
export function hasMore(card: NeedsYouCard, plan: EvidencePlan | null): boolean {
  if (card.action || originText(card.origin)) return true;
  if (!plan) return false;
  return (
    plan.moreFacts > 0 ||
    (card.visual?.length ?? 0) > 1 ||
    (card.why !== null && plan.body.kind !== "reason") ||
    card.evidence.some((item) => item.traceIds?.length)
  );
}

function VisualRef({
  projectId,
  visual,
  preview,
}: {
  projectId: string;
  visual: NeedsYouVisual;
  preview: boolean;
}) {
  const chip =
    "font-medium text-fg-muted underline decoration-line-strong underline-offset-4 hover:text-fg";
  switch (visual.type) {
    case "traces":
      return (
        <span className="flex flex-wrap gap-x-4 gap-y-1">
          {visual.traceIds.map((traceId) => (
            <RefLink
              key={traceId}
              href={traceHref(projectId, traceId)}
              preview={preview}
              className={chip}
            >
              Trace {traceId.slice(0, 8)}
            </RefLink>
          ))}
        </span>
      );
    case "eval":
      return (
        <RefLink
          href={
            visual.runId
              ? runHref(projectId, visual.evalId, visual.runId)
              : evalHref(projectId, visual.evalId)
          }
          preview={preview}
          className={chip}
        >
          Eval result
        </RefLink>
      );
    case "fix":
      return (
        <RefLink
          href={fixHref(projectId, { peek: visual.fixId })}
          preview={preview}
          className={chip}
        >
          Fix in Improvements
        </RefLink>
      );
    case "widget": {
      const title = typeof visual.definition.title === "string" ? visual.definition.title : "Chart";
      return <span>Chart: {title}</span>;
    }
  }
}

/** A reference of the card: a link, or its words only in a preview (no navigation, no prefetch). */
function RefLink({
  href,
  preview,
  className,
  children,
}: {
  href: string;
  preview: boolean;
  className: string;
  children: ReactNode;
}) {
  return preview ? (
    <span className={className}>{children}</span>
  ) : (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}

/** A proposal's exact call: what its accept runs, param by param. */
function ActionDiff({ action }: { action: NonNullable<NeedsYouCard["action"]> }) {
  const { label, effect } = callText(action);
  const lines = Object.entries(action.params).map(
    ([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`,
  );
  return (
    <figure className="flex flex-col gap-1.5">
      <figcaption>
        <span className="font-medium text-fg">It runs</span> {label}{" "}
        <span className="font-mono text-xs text-fg-subtle">{action.operationId}</span>
      </figcaption>
      {effect ? <p>{effect}</p> : null}
      <pre className="font-mono text-xs leading-5 whitespace-pre-wrap text-fg-muted [overflow-wrap:anywhere]">
        {lines.join("\n") || "(no params)"}
      </pre>
    </figure>
  );
}
