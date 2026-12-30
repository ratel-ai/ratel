import { cn } from "@ratel/design-system/cn";
import type { ReactNode } from "react";
import { KIND_DOT } from "@/components/console/traces/kind";
import type { CardLook } from "@/lib/contracts/card-look";
import type { CardEvidenceData, EvidenceStep } from "@/lib/views/home/card-evidence";
import { useCardLook } from "../CardLook";

/** What the evidence of a card is built from, for the bodies that are read and the ones that are not. */

/**
 * How tall each part is, by the look of the card. In the `deck` a body starts at the top of its
 * room, in the `plain` look it stands in the middle.
 */
const ROOM = {
  deck: { body: "h-66", held: "min-h-66", change: "h-30", lines: "pt-2" },
  plain: {
    body: "h-60 *:justify-center",
    held: "min-h-60 justify-center",
    change: "h-32",
    lines: "justify-center",
  },
} as const satisfies Record<CardLook, Record<string, string>>;

/**
 * - `body`: a body that is read, and its skeleton. The longest form of each body fits.
 * - `held`: the least height after a failed read, so the card keeps its place: a body and its facts.
 * - `change`: a fix's change, and its skeleton: four lines, or two sentences, and the rest.
 */
export const useEvidenceRoom = () => ROOM[useCardLook()];

/** A fix's change: the lines that move, removed and added, or what to change in sentences. */
export function ChangedLines({ change }: { change: Extract<CardEvidenceData, { kind: "fix" }> }) {
  const { lines, changes, more } = change;
  const room = useEvidenceRoom();
  return (
    <div className={cn("flex flex-col gap-1.5", room.change, room.lines)}>
      {lines ? (
        <ul
          aria-label="Changed lines"
          className="flex flex-col overflow-clip rounded-md font-mono text-xs"
        >
          {lines.map((line, index) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, in the text's order.
              key={index}
              className={cn(
                "flex h-6 items-center gap-2 px-2.5",
                line.type === "add"
                  ? "bg-success-subtle text-fg"
                  : "bg-danger-subtle text-fg-muted",
              )}
            >
              <span aria-hidden className={line.type === "add" ? "text-success" : "text-danger"}>
                {line.type === "add" ? "+" : "−"}
              </span>
              <span className="sr-only">{line.type === "add" ? "Added: " : "Removed: "}</span>
              <span className="min-w-0 truncate" title={line.text}>
                {line.text}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="flex flex-col gap-1.5 text-sm text-fg">
          {changes.map((text) => (
            <li key={text} className="line-clamp-2 text-pretty">
              {text}
            </li>
          ))}
        </ul>
      )}
      {more > 0 ? (
        <p className="text-xs text-fg-subtle">
          {more} more {more === 1 ? "line" : "lines"} in the fix
        </p>
      ) : null}
    </div>
  );
}

/** Facts as rows: what it is, then its value. No frame and no heading: the card has both. */
export function FactRows({
  rows,
}: {
  rows: readonly { key: string; label: ReactNode; value?: ReactNode }[];
}) {
  return (
    <dl className="flex flex-col divide-y divide-line text-ui">
      {rows.map(({ key, label, value }) => (
        <div key={key} className="flex min-h-10 items-center gap-4 py-2">
          <dt className="min-w-0 flex-1 text-fg-muted [overflow-wrap:anywhere]">{label}</dt>
          <dd className="line-clamp-2 max-w-[60%] text-right font-medium text-fg tabular-nums [overflow-wrap:anywhere]">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** One small line for a card in one column: a label over a figure or some words, and a picture. */
export function PreviewLine({
  label,
  figure,
  text,
  wide = false,
  children,
}: {
  label: string;
  figure?: ReactNode;
  text?: string;
  /** The picture takes the line, under its label. */
  wide?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn("flex h-13 min-w-0", wide ? "flex-col justify-between" : "items-center gap-6")}
    >
      <div className={cn("flex min-w-0 flex-col gap-0.5", children && !wide && "shrink-0")}>
        <p className="truncate text-xs text-fg-subtle">{label}</p>
        {figure ? <p className="numeral text-fg">{figure}</p> : null}
        {text ? <p className="line-clamp-1 text-sm text-fg">{text}</p> : null}
      </div>
      {children ? <div className="min-w-0 flex-1">{children}</div> : null}
    </div>
  );
}

/** A step of a run, at its place in the time of the run. */
export function Bar({ step, className }: { step: EvidenceStep; className?: string }) {
  const left = Math.min(100, Math.max(0, step.offsetRatio * 100));
  const width = Math.min(100 - left, Math.max(0, step.durationRatio * 100));
  return (
    <span aria-hidden className={cn("relative block rounded-[2px] bg-mark-track/50", className)}>
      <span
        className={cn(
          "absolute inset-y-0 rounded-[2px]",
          step.failed ? "bg-danger" : KIND_DOT[step.kind],
        )}
        style={{ left: `${left}%`, width: `max(3px, ${width}%)` }}
      />
    </span>
  );
}
