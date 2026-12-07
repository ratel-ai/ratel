import type { z } from "zod";

/** The first message for each top field, as the forms show it under that field. */
export function fieldErrors(issues: readonly z.core.$ZodIssue[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issues) {
    const key = String(issue.path[0] ?? "");
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

/** The server's issues (`path` as `a.b`) in the same shape. */
export function serverFieldErrors(
  issues: readonly { path: string; message: string }[] | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of issues ?? []) {
    const key = issue.path.split(".")[0] ?? "";
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

/** A required field's label: the accent asterisk, as the skill editor; the control carries `aria-required`. */
export function required(label: string) {
  return (
    <>
      {label}
      <span aria-hidden className="text-accent-mark">
        {" "}
        *
      </span>
    </>
  );
}

export const STATUS_OPTIONS = [
  { value: "draft", label: "Draft" },
  { value: "published", label: "Published" },
] as const;
