import { HINTS, type HintKind } from "./notes";

/**
 * The prompt a hint puts in the agent's box: it names the real thing on the page (the panel, the
 * trace, the run, the dashboard), from what the page already has. A value that is missing falls
 * back to the hint's generic prompt (`HINTS`). Long values are cut, so the box stays short.
 */

/** What the page knows about the hint's subject. Every field is optional. */
export type HintSubject = {
  /** A panel's, an eval's or a dashboard's name. */
  title?: string;
  /** What failed, as the member sees it: a refusal's message, an error type. */
  error?: string;
  /** A trace's or a run's id. */
  id?: string;
};

const TITLE_MAX = 60;
const ERROR_MAX = 120;
const ID_MAX = 8;

/** The prompt for `kind`, with `subject` in it when the page knows it. */
export function hintPrompt(kind: HintKind, subject: HintSubject | undefined): string {
  const title = cut(subject?.title, TITLE_MAX);
  const error = firstLine(subject?.error);
  const id = subject?.id?.trim() ? subject.id.trim().slice(0, ID_MAX) : null;
  switch (kind) {
    case "explore-failed":
      if (!title) break;
      return error
        ? `The query of the "${title}" panel failed: ${sentence(error)} Help me fix it.`
        : `The query of the "${title}" panel failed. Help me fix it.`;
    case "explore":
      if (!title) break;
      return `Help me with the query of the "${title}" panel.`;
    case "trace-failed":
      if (!id) break;
      return error
        ? `Why did trace ${id} fail? The error is ${sentence(error)}`
        : `Why did trace ${id} fail?`;
    case "eval-failed":
      if (!id || !title) break;
      return `What broke in run ${id} of "${title}"?`;
    case "dashboard-empty":
      if (!title) break;
      return `Build the "${title}" dashboard for me.`;
    case "explore-open":
      break;
  }
  return HINTS[kind].prompt;
}

/** The value, trimmed and cut to `max` characters with an ellipsis; null when empty. */
function cut(value: string | undefined, max: number): string | null {
  const text = value?.replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** An error's first line, cut: never a stack under it. */
function firstLine(value: string | undefined): string | null {
  return cut(value?.trim().split("\n")[0], ERROR_MAX);
}

/** The text as a sentence: one full stop at its end. */
function sentence(text: string): string {
  return /[.!?…]$/.test(text) ? (text.endsWith("…") ? `${text}.` : text) : `${text}.`;
}
