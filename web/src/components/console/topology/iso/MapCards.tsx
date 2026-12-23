import { cn } from "@ratel/design-system/cn";
import { Ellipsis } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { MapLine, MapSystem } from "@/lib/views/project-entities/iso/model";
import {
  type CardFact,
  cardFacts,
  lineText,
  reasonSentence,
  volumeText,
} from "@/lib/views/project-entities/iso/words";
import type { CardLink } from "./IsoCanvas";
import { KINDS } from "./iso-kinds";

/** The cards of the map: of a system with its facts, and of a line. The engine places them. */

/** `kept`: a press opened it, so it stays and has its link. */
export function SystemCard({
  system,
  link,
  kept,
}: {
  system: MapSystem;
  link: CardLink | undefined;
  kept: boolean;
}) {
  const Icon = system.folded ? Ellipsis : KINDS[system.kind].icon;
  const reason = reasonSentence(system);
  const facts = cardFacts(system);
  return (
    <CardFrame id={system.id} kept={kept}>
      <p className="flex items-start gap-2">
        <Icon aria-hidden className="mt-px size-4 shrink-0 text-fg-faint" strokeWidth={1.5} />
        <b className="min-w-0 break-words font-medium">{system.name}</b>
        <span className="ml-auto shrink-0 pl-4 text-fg-subtle tabular-nums">
          {volumeText(system)}
        </span>
      </p>
      {system.folded ? (
        <p className="iso-sentence mt-1 break-words text-fg-subtle">
          {system.folded.map((node) => node.name).join(", ")}
        </p>
      ) : null}
      {reason ? <p className="iso-sentence mt-1 text-pretty text-fg-subtle">{reason}</p> : null}
      {facts.length > 0 ? (
        <dl className="mt-2.5 flex flex-wrap gap-x-5 gap-y-2">
          {facts.map((fact) => (
            <div key={fact.label}>
              <dt className="text-xs text-fg-subtle">{fact.label}</dt>
              <dd className={cn("text-sm tabular-nums", TONES[fact.tone])}>{fact.text}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {link ? (
        <Link
          href={link.href}
          className="mt-3 inline-flex h-8 items-center rounded-md bg-hover px-3 font-medium outline-none transition-colors duration-150 hover:bg-selected focus-visible:ring-2 focus-visible:ring-focus motion-reduce:transition-none max-lg:h-11"
        >
          {link.label}
        </Link>
      ) : null}
    </CardFrame>
  );
}

export function LineCard({ line, from, to }: { line: MapLine; from: string; to: string }) {
  return (
    <CardFrame id={line.id} kept={false}>
      <p className="break-words font-medium">{`${from} to ${to}`}</p>
      <p className="text-fg-subtle tabular-nums">{lineText(line)}</p>
    </CardFrame>
  );
}

const TONES: Readonly<Record<CardFact["tone"], string>> = {
  plain: "text-fg",
  look: "text-look",
  none: "text-fg-faint",
};

function CardFrame({ id, kept, children }: { id: string; kept: boolean; children: ReactNode }) {
  return (
    <div
      data-iso-card={id}
      data-kept={kept ? "" : undefined}
      className="iso-card cursor-default rounded-xl bg-overlay px-4 pt-3 pb-3.5 text-left text-fg text-ui shadow-overlay"
    >
      {children}
    </div>
  );
}
