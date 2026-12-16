import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import Link from "next/link";
import type { ReactNode } from "react";
import { evalHref, runHref } from "@/lib/views/evals/paths";
import { fixHref } from "@/lib/views/fixes/href";
import { callText } from "@/lib/views/home/card-buttons";
import type { NeedsYouCard, NeedsYouVisual } from "@/lib/views/home/needs-you";
import { traceHref } from "@/lib/views/scorers/paths";

/**
 * What a card holds behind `Show more…`: why it matters, the evidence, the visuals and a
 * proposal's change. It is part of the card, with no line above it and no frame of its own. It stays in
 * the page while closed, so the card's toggle always names it.
 */
export function AgentCardDetails({
  id,
  open,
  projectId,
  card,
  wide,
  preview = false,
}: {
  id: string;
  open: boolean;
  projectId: string;
  card: NeedsYouCard;
  /** The large card: the evidence takes two columns on a wide screen. */
  wide: boolean;
  /** A card that is not made yet: its trace and eval references are words, not links. */
  preview?: boolean;
}) {
  return (
    <div id={id} className={open ? "flex flex-col gap-2.5 pt-1" : "hidden"} data-card-details>
      {card.why ? <p className="max-w-3xl text-ui text-fg-muted">{card.why}</p> : null}
      {card.evidence.length > 0 ? (
        <ul
          className={cn("grid gap-x-8 gap-y-0.5 text-ui text-fg-muted", wide && "lg:grid-cols-2")}
          aria-label="Evidence"
        >
          {card.evidence.map((item) => (
            <li key={JSON.stringify(item)}>
              {item.label}
              {item.value ? <span className="font-medium text-fg">: {item.value}</span> : null}
              {item.traceIds?.map((traceId) => (
                <RefLink
                  key={traceId}
                  href={traceHref(projectId, traceId)}
                  preview={preview}
                  className="ml-2 text-accent-mark hover:underline"
                >
                  {traceId.slice(0, 8)}
                </RefLink>
              ))}
            </li>
          ))}
        </ul>
      ) : null}
      {card.visual?.length ? (
        <ul className="flex flex-wrap gap-2 text-ui">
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

/** The fix a card asks about (RTL-2302): its `fix` visual, when it has one. */
export function cardFixId(card: Pick<NeedsYouCard, "visual">): string | null {
  const visual = card.visual?.find((item) => item.type === "fix");
  return visual?.type === "fix" ? visual.fixId : null;
}

/** Whether a card has anything behind `Show more…` besides a long summary. */
export function hasCardDetails(
  card: Pick<NeedsYouCard, "why" | "evidence" | "visual" | "action">,
): boolean {
  return Boolean(card.why || card.evidence.length > 0 || card.visual?.length || card.action);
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
  // A chip of the card: a ground, no border.
  const chip = cn(buttonVariants({ variant: "ghost", size: "sm" }), "bg-fg/6 text-fg");
  switch (visual.type) {
    case "traces":
      return (
        <span className="flex flex-wrap gap-1">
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
      return <span className={chip}>Chart: {title}</span>;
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

/** A proposal's operation call as a diff: what it adds. */
function ActionDiff({ action }: { action: NonNullable<NeedsYouCard["action"]> }) {
  const { label, effect } = callText(action);
  const lines = Object.entries(action.params).map(
    ([key, value]) => `+ ${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`,
  );
  return (
    <figure className="flex flex-col gap-1.5">
      <figcaption className="text-ui text-fg-muted">
        <span className="font-medium text-fg">What will change</span> {label}{" "}
        <span className="font-mono text-xs text-fg-subtle">{action.operationId}</span>
      </figcaption>
      {effect ? <p className="text-ui text-fg-muted">{effect}</p> : null}
      <pre className="overflow-x-auto rounded-md bg-app/70 px-2.5 py-1.5 font-mono text-xs text-success">
        {lines.join("\n") || "(no params)"}
      </pre>
    </figure>
  );
}
