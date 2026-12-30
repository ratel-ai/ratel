import { buttonVariants } from "@ratel/design-system/button-variants";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import type { ReactNode } from "react";
import type { MapPart, Suggestion } from "@/lib/views/harness/map-model";
import type { PartAdviceView } from "@/lib/views/harness/page-model";
import { PartAdvice } from "./PartAdvice";

/** A part of the agent: its facts, and the suggestions with a link to where a person acts on each. */
export function PartView({ part, fixesComplete }: { part: MapPart; fixesComplete: boolean }) {
  return (
    <>
      <PartFacts part={part} />
      <PartFixes suggestions={part.suggestions} fixesComplete={fixesComplete} />
    </>
  );
}

/**
 * A part that a run can improve: what is live now in one line, the result of a run (`children`), and
 * the suggestions that this result does not show.
 */
export function LearnedPartView({
  part,
  runId,
  noRun,
  advice,
  otherHref,
  share,
  fixesComplete,
  children,
}: {
  part: MapPart;
  /** The run in `children`. */
  runId: string | null;
  /** Why there is no run to show. */
  noRun: string | null;
  /** Whether a new run of this part is worth it. */
  advice: PartAdviceView;
  /** The page of the playbook, for a prompt that no run can rewrite. */
  otherHref: string;
  /** What the part adds to the overall score. */
  share?: ReactNode;
  fixesComplete: boolean;
  children?: ReactNode;
}) {
  const others = part.suggestions.filter((one) => one.runId === null || one.runId !== runId);
  return (
    <>
      <p className="text-ui text-fg-muted" data-live-now="">
        {part.known ? "Live now: " : ""}
        {part.fact}
        {part.work ? ` (${part.work.label}: ${part.work.text})` : ""}
      </p>
      {share}
      {part.blocked ? (
        <Callout
          title="No prompt that Ratel can rewrite"
          action={
            <Link href={otherHref} className="text-ui font-medium text-fg hover:underline">
              Open the playbook
            </Link>
          }
        >
          {part.blocked}
        </Callout>
      ) : runId ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-ui" data-run-advice="">
          <PartAdvice advice={advice} />
        </p>
      ) : null}
      {noRun && !part.blocked ? (
        <p className="max-w-3xl text-sm text-fg-muted" data-no-run="">
          {noRun}
        </p>
      ) : null}
      {children}
      {others.length > 0 || !fixesComplete ? (
        <PartFixes suggestions={others} fixesComplete={fixesComplete} />
      ) : null}
    </>
  );
}

function PartFacts({ part }: { part: MapPart }) {
  if (part.facts.length === 0) {
    return (
      <p className="text-sm text-fg-muted" data-unknown="">
        {part.fact}.
      </p>
    );
  }
  return (
    <dl className="flex flex-wrap gap-x-10 gap-y-4" data-facts="">
      {part.facts.map(({ label, value }) => (
        <div key={label}>
          <dt className="text-xs text-fg-subtle">{label}</dt>
          <dd className="text-sm font-medium text-fg tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The open fixes of a part. Nothing ships from here: each one opens on the Fixes page. */
export function PartFixes({
  suggestions,
  fixesComplete,
}: {
  suggestions: readonly Suggestion[];
  fixesComplete: boolean;
}) {
  const unread = fixesComplete
    ? null
    : "Some fixes could not be read, so there can be more suggestions.";
  if (suggestions.length === 0) {
    return (
      <p className="text-sm text-fg-muted" data-no-suggestions="">
        {unread ?? "No suggestions for this part now."}
      </p>
    );
  }
  const count = suggestions.length;
  return (
    <Section title={count === 1 ? "1 suggestion" : `${count} suggestions`} surface>
      <ul>
        {suggestions.map(({ id, title, text, href, source }) => (
          <li
            key={id}
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-line px-4 py-3 not-first:border-t"
          >
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-sm font-medium text-fg">{title}</p>
              <p className="text-ui text-fg-muted">{text}</p>
            </div>
            <Link href={href} className={buttonVariants({ variant: "secondary", size: "sm" })}>
              {source === "fix" ? "Open the fix" : "Open the result"}
            </Link>
          </li>
        ))}
      </ul>
      {unread ? (
        <p className="border-t border-line px-4 py-3 text-xs text-fg-subtle">{unread}</p>
      ) : null}
    </Section>
  );
}
