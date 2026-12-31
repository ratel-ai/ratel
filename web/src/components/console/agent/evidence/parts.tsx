import { cn } from "@ratel/design-system/cn";
import type { ReactNode } from "react";
import type { CardEvidenceData } from "@/lib/views/home/card-evidence";

/** What the evidence of a card is built from, for the bodies that are read and the ones that are not. */

/** The height of a body that is read, and of its skeleton: the longest form of each body fits. */
export const EVIDENCE_HEIGHT = "h-60";
/** The least height after a failed read, so the card keeps its place: a body and its facts. */
export const HELD_HEIGHT = "min-h-60";
/** The height of a fix's change, and of its skeleton: four lines, or two sentences, and the rest. */
export const CHANGE_HEIGHT = "h-32";

/** A fix's change: the lines that move, removed and added, or what to change in sentences. */
export function ChangedLines({ change }: { change: Extract<CardEvidenceData, { kind: "fix" }> }) {
  const { lines, changes, more } = change;
  return (
    <div className={cn("flex flex-col justify-center gap-1.5", CHANGE_HEIGHT)}>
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
