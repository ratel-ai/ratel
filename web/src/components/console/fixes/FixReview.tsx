import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useId } from "react";
import { FIX_STAGE_TONE, FixCardFace } from "@/components/console/agent/FixCardFace";
import type { FixStageView } from "@/lib/agents/fix-requests/view";
import { type FixCardVisual, liveShown } from "@/lib/views/fix-requests/card-visual";
import type { FixExample } from "@/lib/views/fix-tests/example";
import type { Fix } from "@/lib/views/fixes/types";

/**
 * The example-first pieces of a fix's panel (RTL-2306, `fixRequests`): the stage line, the answer
 * that the fix changes, the metric strip (the live metric next to the eval results, each labeled
 * with its source, as on the fix's card) and the verification note. `FixDetail` puts them in order.
 */

/** What the fixes page reads for the panel: each open fix's face and each tested fix's example. */
export type FixReview = {
  faces: Readonly<Record<string, FixCardVisual>>;
  examples: Readonly<Record<string, FixExample>>;
};

/** One fix's part of `FixReview`. */
export type FixReviewOf = {
  face: FixCardVisual | null;
  example: FixExample | null;
  stage: FixStageView | null;
};

const LINK =
  "inline-flex shrink-0 items-center gap-1 rounded-md text-xs text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus";

/** The fix's kind and task, and its stage at the end of the line. */
export function ReviewHeader({ face }: { face: FixCardVisual }) {
  return (
    <div className="flex items-center gap-2 text-xs" data-fix-review-stage={face.stage.code}>
      <span className="min-w-0 truncate text-fg-muted">
        {face.task ? `${face.kindLabel} · ${face.task}` : face.kindLabel}
      </span>
      <span className={`ml-auto shrink-0 font-medium ${FIX_STAGE_TONE[face.stage.tone]}`}>
        {face.stage.label}
      </span>
    </div>
  );
}

/**
 * The answer the fix changes: an eval case's input with the current answer and the candidate's,
 * from the fix's test. A prompt edit with no tested example shows one failed run that it stands
 * on, with its error and a link to the run. Null when the fix has neither.
 */
export function AffectedAnswer({ fix, example }: { fix: Fix; example: FixExample | null }) {
  if (example) {
    return (
      <ReviewSection title="An answer the fix changes" hint={`Eval case · ${example.caseName}`}>
        <div className="flex flex-col gap-3 rounded-lg bg-fg/[0.03] p-3.5" data-fix-example="eval">
          {example.withheld ? (
            <p className="text-ui text-fg-muted" data-fix-example-withheld>
              This case was copied from a trace, and this project does not let Ratel read captured
              text. Open the trial to see what the eval keeps.
            </p>
          ) : null}
          {example.input ? (
            <p className="text-sm font-medium whitespace-pre-wrap text-fg">{example.input}</p>
          ) : null}
          {example.withheld ? null : (
            <Answer label="Current" tone="current" text={example.current ?? "No answer."} />
          )}
          {example.candidate ? (
            <Answer
              label="Candidate"
              tone={example.change === "regressed" ? "worse" : "candidate"}
              text={example.candidate}
            />
          ) : null}
          {example.candidateHref ? (
            <Link href={example.candidateHref} className={LINK}>
              Open the candidate's trial
              <ArrowUpRight aria-hidden className="size-3" />
            </Link>
          ) : null}
        </div>
      </ReviewSection>
    );
  }
  const detail = fix.detail;
  if (detail.source !== "prompt") return null;
  const trace = detail.evidence.traces[0];
  const error = detail.evidence.errors[0];
  if (!trace && !error) return null;
  return (
    <ReviewSection title="A run the fix is for" hint="Not tested yet: no candidate answer">
      <div className="flex flex-col gap-2 rounded-lg bg-fg/[0.03] p-3.5" data-fix-example="run">
        {error ? <Answer label="Current" tone="worse" text={error} /> : null}
        {trace ? (
          <Link href={trace.href} className={LINK}>
            Open the run
            <ArrowUpRight aria-hidden className="size-3" />
          </Link>
        ) : null}
      </div>
    </ReviewSection>
  );
}

/** The live metric next to the eval results, as on the fix's card. */
export function MetricStrip({ face }: { face: FixCardVisual }) {
  if (!liveShown(face) && !face.eval) return null;
  // The attention items are said once, in the verification note under it.
  return <FixCardFace fix={{ ...face, attention: [], untested: undefined }} />;
}

/**
 * What Ratel checked, in one note: the versions tested on the same cases with no regression, or
 * each item that needs attention. Null when there is nothing to say.
 */
export function VerificationNote({ review }: { review: FixReviewOf }) {
  const face = review.face;
  const test = review.stage?.test ?? null;
  if (face?.stage.tone === "ready" && test?.state === "done" && test.passed && test.method) {
    return (
      <p
        className="rounded-lg border border-success/30 bg-success/8 px-3.5 py-2.5 text-ui text-fg"
        data-fix-verification="passed"
      >
        Ratel tested {test.method.baseline.label} and {test.method.candidate.label} on the same{" "}
        {test.coverage.compared} cases. No regressions.
      </p>
    );
  }
  // The stage's own items: they show also when the faces could not be read.
  const attention = face?.attention ?? review.stage?.attention.map((item) => item.text) ?? [];
  if (attention.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-1.5 rounded-lg border border-warning/35 bg-warning/8 px-3.5 py-2.5"
      data-fix-verification="attention"
    >
      <p className="text-xs font-semibold text-fg">Needs attention before it can be applied</p>
      <ul className="flex flex-col gap-1 text-ui text-fg-muted">
        {attention.map((text) => (
          <li key={text} className="flex gap-2">
            <span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-warning" />
            {text}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ReviewSection({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="flex items-baseline gap-2 text-ui font-semibold text-fg">
        {title}
        {hint ? <span className="truncate text-xs font-normal text-fg-subtle">{hint}</span> : null}
      </h3>
      {children}
    </section>
  );
}

const ANSWER_TONE = {
  current: "text-fg-muted",
  candidate: "text-success",
  worse: "text-danger",
} as const;

function Answer({
  label,
  tone,
  text,
}: {
  label: string;
  tone: keyof typeof ANSWER_TONE;
  text: string;
}) {
  return (
    <div className="grid grid-cols-[5.5rem_1fr] gap-2 text-ui">
      <span className={`text-xs font-semibold ${ANSWER_TONE[tone]}`}>{label}</span>
      <p className="min-w-0 whitespace-pre-wrap break-words text-fg">{text}</p>
    </div>
  );
}
