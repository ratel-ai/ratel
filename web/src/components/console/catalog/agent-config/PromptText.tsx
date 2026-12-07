import { Fragment } from "react";

const VARIABLE = /\{\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\}\}/g;

interface Segment {
  /** Where the segment starts in the text: unique, so it keys the segment. */
  at: number;
  text: string;
  variable: boolean;
}

/** The text cut into plain runs and `{{variable}}` runs, in order. */
function segments(text: string): Segment[] {
  const out: Segment[] = [];
  let at = 0;
  for (const match of text.matchAll(VARIABLE)) {
    const start = match.index ?? 0;
    if (start > at) out.push({ at, text: text.slice(at, start), variable: false });
    out.push({ at: start, text: match[0], variable: true });
    at = start + match[0].length;
  }
  if (at < text.length) out.push({ at, text: text.slice(at), variable: false });
  return out;
}

/** A prompt's text as the model reads it, each `{{variable}}` marked so it stands out. */
export function PromptText({ text, className }: { text: string; className?: string }) {
  return (
    <pre
      className={
        className ??
        "max-h-96 overflow-auto rounded-lg border border-line bg-raised px-3 py-2.5 font-mono text-xs leading-5 whitespace-pre-wrap text-fg"
      }
    >
      {segments(text).map((segment) =>
        segment.variable ? (
          <span key={segment.at} className="rounded-sm bg-accent-subtle px-0.5 text-accent-mark">
            {segment.text}
          </span>
        ) : (
          <Fragment key={segment.at}>{segment.text}</Fragment>
        ),
      )}
    </pre>
  );
}
