import { StatusDot } from "@ratel/design-system/badge";
import { CodeBlock, CopyButton } from "@ratel/design-system/code";
import { Disclosure } from "@ratel/design-system/disclosure";
import { NounIcon } from "@ratel/design-system/entity";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useId } from "react";
import { GainVisual } from "@/components/console/health/focused/TaskVisuals";
import { FixSource } from "@/components/console/lineage/FixSource";
import { formatStamp } from "@/lib/console/settings/format";
import { formatCount } from "@/lib/readings/trace-signals/claims";
import { type FixMeasured, type FixVerdict, weekly } from "@/lib/views/fixes/session-effect";
import type { SessionSuggestion } from "@/lib/views/fixes/session-suggestions";
import { type FixShipped, shippedLabel } from "@/lib/views/fixes/shipped";
import type {
  AgentFixFinding,
  CraftDetail,
  Fix,
  FixSessionEvidence,
  HallucinationDetail,
  IssueDetail,
  RewriteDetail,
  SessionIssueDetail,
} from "@/lib/views/fixes/types";
import { AgentInstructions } from "./AgentInstructions";
import { AffectsLinks } from "./FixAffects";
import { EffectList, EffectValue, EvidenceValue } from "./FixCells";
import {
  AffectedAnswer,
  type FixReviewOf,
  MetricStrip,
  ReviewHeader,
  ReviewSection,
  VerificationNote,
} from "./FixReview";
import { FixTraces } from "./FixTraces";
import { KIND_MOTION_STYLES, KindMotion } from "./KindMotion";
import { FIX_KIND_ICONS } from "./kind-icons";
import { PromptEditChange } from "./PromptEditChange";

/**
 * One fix in the Panel, visual first: the kind's mark and the effect as a big
 * figure with its evidence, the actions, what it touches as pins, a rewrite's
 * before and after, the issues it resolves as compact rows, then the change.
 * The derivations and the drafted change's facts wait behind "Details".
 *
 * With `review` (RTL-2306, `fixRequests`) the panel is example first, in the order a reviewer
 * decides in: the stage, the answer the fix changes, the live metric next to the eval results,
 * what Ratel verified or what needs attention, the proposed change, the evidence and the history
 * (closed), the eval results in full, then the decision and the actions at its foot.
 */
export function FixDetail({
  fix,
  actions,
  projectId,
  gate,
  request,
  test,
  shipped = null,
  proven = false,
  review = null,
  history,
}: {
  fix: Fix;
  actions: ReactNode;
  projectId?: string;
  gate?: ReactNode;
  /** What the fix asks of a person now and its past decisions (`fixRequests`), at the top. */
  request?: ReactNode;
  /** A prompt edit's sandbox test (RTL-2304): test results, apart from the live metrics. */
  test?: ReactNode;
  /**
   * Proven fixes (`sessionIssues`): the fix's title first and its effect under the actions, the
   * instructions for a coding agent shown in a box with their copy button, the issues'
   * traces in the Panel, and the change in its sentence and steps, with why it holds folded.
   */
  proven?: boolean;
  /** Its newest shipment (RC-72); null when it has not shipped. */
  shipped?: FixShipped | null;
  /** The example-first panel (`fixRequests`, RTL-2306); null keeps the panel as before. */
  review?: FixReviewOf | null;
  /** The fix's past decisions, under Evidence and history in the example-first panel. */
  history?: ReactNode;
}) {
  const detail = fix.detail;
  if (review) {
    return (
      <ExampleFirst
        fix={fix}
        review={review}
        actions={actions}
        projectId={projectId}
        gate={gate}
        decision={request}
        history={history}
        test={test}
        shipped={shipped}
        proven={proven}
      />
    );
  }
  return (
    <div
      className="flex flex-col gap-7"
      data-fix-detail={fix.id}
      data-fix-source={fix.source}
      data-fix-group={fix.group}
    >
      {request ?? null}
      {/* Where it came from (RC-45). */}
      {projectId ? <FixSource projectId={projectId} fix={fix} /> : null}
      {proven ? (
        <ProvenHero fix={fix} actions={actions} projectId={projectId} />
      ) : (
        <Hero fix={fix} actions={actions} />
      )}
      {shipped ? <ShippedSection shipped={shipped} /> : null}
      {detail.source === "session" && detail.measured ? (
        <MeasuredSection measured={detail.measured} />
      ) : null}
      {gate ?? null}
      {test ?? null}
      <AffectsLinks subject={fix.subject} />
      {detail.source === "rewrite" ? (
        <BeforeAfter detail={detail} applied={fix.status === "applied"} />
      ) : null}
      {detail.source === "prompt" ? (
        <PromptEditChange fixId={fix.id} detail={detail} projectId={projectId} />
      ) : null}
      <IssuesSection fix={fix} />
      {proven && projectId ? <FixTraces projectId={projectId} fix={fix} /> : null}
      {detail.source === "session" ? <SessionFigures figures={detail.figures} /> : null}
      {detail.source === "session" && detail.agent ? <AgentFinding agent={detail.agent} /> : null}
      {detail.source === "craft" ? <CraftChange fix={fix} detail={detail} short={proven} /> : null}
      {detail.source === "session" && detail.suggestions && detail.suggestions.length > 0 ? (
        <SuggestedChange suggestions={detail.suggestions} caveat={detail.caveat} short={proven} />
      ) : detail.source === "issue" || detail.source === "intent" || detail.source === "session" ? (
        <IssueChange detail={detail} />
      ) : null}
      {fix.session ? <SessionEvidence session={fix.session} short={proven} /> : null}
      {detail.source === "hallucination" ? <HallucinationChange detail={detail} /> : null}
      {detail.source === "craft" ? <CraftDetails detail={detail} fix={fix} /> : null}
    </div>
  );
}

/** The panel in the order of the review (RTL-2306): see `FixDetail`. */
function ExampleFirst({
  fix,
  review,
  actions,
  projectId,
  gate,
  decision,
  history,
  test,
  shipped,
  proven,
}: {
  fix: Fix;
  review: FixReviewOf;
  actions: ReactNode;
  projectId?: string;
  gate?: ReactNode;
  decision?: ReactNode;
  history?: ReactNode;
  test?: ReactNode;
  shipped: FixShipped | null;
  proven: boolean;
}) {
  const detail = fix.detail;
  return (
    <div
      className="flex flex-col gap-6"
      data-fix-detail={fix.id}
      data-fix-source={fix.source}
      data-fix-group={fix.group}
      data-fix-layout="example-first"
    >
      {review.face ? <ReviewHeader face={review.face} /> : null}
      <AffectedAnswer fix={fix} example={review.example} />
      {review.face ? <MetricStrip face={review.face} /> : null}
      <VerificationNote review={review} />
      <ProposedChange fix={fix} projectId={projectId} proven={proven} />
      <Disclosure title="Evidence and history" hint="where it comes from, its numbers, decisions">
        <div className="flex flex-col gap-6">
          {projectId ? <FixSource projectId={projectId} fix={fix} /> : null}
          <Hero fix={fix} actions={null} />
          {shipped ? <ShippedSection shipped={shipped} /> : null}
          {detail.source === "session" && detail.measured ? (
            <MeasuredSection measured={detail.measured} />
          ) : null}
          <AffectsLinks subject={fix.subject} />
          <IssuesSection fix={fix} />
          {proven && projectId ? <FixTraces projectId={projectId} fix={fix} /> : null}
          {detail.source === "session" ? <SessionFigures figures={detail.figures} /> : null}
          {detail.source === "session" && detail.agent ? (
            <AgentFinding agent={detail.agent} />
          ) : null}
          {fix.session ? <SessionEvidence session={fix.session} short={proven} /> : null}
          {detail.source === "craft" ? <CraftDetails detail={detail} fix={fix} /> : null}
          {history ?? null}
        </div>
      </Disclosure>
      {test || gate ? (
        <ReviewSection title="Eval results" hint="test cases, not live runs">
          {test ?? null}
          {gate ?? null}
        </ReviewSection>
      ) : null}
      <footer className="flex flex-col gap-3 border-t border-line pt-4" data-fix-review-footer>
        {decision ?? null}
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </footer>
    </div>
  );
}

/** The change itself, as each source states it: a diff, a rewrite, the drafted change or the steps. */
function ProposedChange({
  fix,
  projectId,
  proven,
}: {
  fix: Fix;
  projectId?: string;
  proven: boolean;
}) {
  const detail = fix.detail;
  return (
    <>
      {detail.source === "rewrite" ? (
        <BeforeAfter detail={detail} applied={fix.status === "applied"} />
      ) : null}
      {detail.source === "prompt" ? (
        <PromptEditChange fixId={fix.id} detail={detail} projectId={projectId} />
      ) : null}
      {detail.source === "craft" ? <CraftChange fix={fix} detail={detail} short={proven} /> : null}
      {detail.source === "session" && detail.suggestions && detail.suggestions.length > 0 ? (
        <SuggestedChange suggestions={detail.suggestions} caveat={detail.caveat} short={proven} />
      ) : detail.source === "issue" || detail.source === "intent" || detail.source === "session" ? (
        <IssueChange detail={detail} />
      ) : null}
    </>
  );
}

function DetailSection({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-ui font-semibold text-fg">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The release it went out in, when, and its shipment on Ship with the trail back to the run. */
function ShippedSection({ shipped }: { shipped: FixShipped }) {
  return (
    <DetailSection title="Shipped">
      <div
        className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line px-3 py-2"
        data-fix-shipped={shipped.version}
      >
        <StatusDot tone="success" label={shippedLabel(shipped)} className="text-fg" />
        <time dateTime={shipped.shippedAt} className="text-xs text-fg-subtle tabular-nums">
          {formatStamp(shipped.shippedAt)}
        </time>
        <Link href={shipped.href} className={`${LINK} ml-auto`}>
          Open on Ship
          <ArrowUpRight aria-hidden className="size-3" />
        </Link>
      </div>
    </DetailSection>
  );
}

const VERDICT_TONE: Readonly<
  Record<FixVerdict, "success" | "info" | "warning" | "danger" | "neutral">
> = { working: "success", better: "warning", same: "warning", worse: "danger", early: "neutral" };

/** An applied session fix, measured: the verdict, how often the issue happened a week before and since, and the counts behind them. */
function MeasuredSection({ measured }: { measured: FixMeasured }) {
  // A fix with a target is read on its own number; the rest on how often the issue happens a week.
  const sides = measured.target
    ? [
        { label: "Before", value: measured.target.before },
        { label: "Since applied", value: measured.target.since ?? "Not read yet" },
        { label: "Target", value: measured.target.goal },
      ]
    : [
        {
          label: "Before",
          value: measured.before ? `${weekly(measured.before.perWeek)} a week` : "Not read yet",
        },
        {
          label: "Since applied",
          value: measured.since ? `${weekly(measured.since.perWeek)} a week` : "Not read yet",
        },
      ];
  return (
    <DetailSection title="Since it was applied">
      <div
        className="flex flex-col gap-3 rounded-lg border border-line px-3 py-3"
        data-fix-measured={measured.verdict}
      >
        <StatusDot
          tone={VERDICT_TONE[measured.verdict]}
          label={measured.label}
          className="text-fg"
        />
        {measured.target ? (
          <p className="text-ui text-fg" data-fix-target="">
            {measured.target.measure}
          </p>
        ) : null}
        <dl className={measured.target ? "grid grid-cols-3 gap-2" : "grid grid-cols-2 gap-2"}>
          {sides.map(({ label, value }) => (
            <div
              key={label}
              className="flex flex-col gap-0.5 rounded-md border border-line px-3 py-2"
            >
              <dt className="text-xs text-fg-subtle">{label}</dt>
              <dd className="text-sm font-medium text-fg tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-fg-muted tabular-nums">{measured.sentence}</p>
      </div>
    </DetailSection>
  );
}

/** What the effect is counted on, under the big figure. */
function effectCaption(fix: Fix): string | null {
  const effect = fix.effect;
  if (!effect) return null;
  if (effect.basis === "replay")
    return effect.detail
      ? `${effect.detail}, in a replay of past searches`
      : "In a replay of past searches";
  const window = fix.gain?.windowDays ? `based on ${fix.gain.windowDays} days of runs` : null;
  const parts = [effect.detail, window].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? capitalize(parts.join(", ")) : null;
}

/** The kind's mark, the effect as a big figure (else what the issue costs today), the evidence, and what to do. */
function Hero({ fix, actions }: { fix: Fix; actions: ReactNode }) {
  const Icon = FIX_KIND_ICONS[fix.kind];
  const caption = effectCaption(fix);
  // An applied session fix leads with what its measurement says, not with a saving still to come.
  const measured = fix.detail.source === "session" ? (fix.detail.measured ?? null) : null;
  // Not measured: the size of the problem it removes, as Agent health counts it, says what it is worth.
  const today =
    fix.effect || measured
      ? null
      : (fix.issues.find((issue) => issue.figure !== null)?.figure ?? null);
  return (
    <section
      aria-label="What it does"
      className="flex flex-col gap-4 rounded-lg border border-line bg-raised p-4"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-line bg-app">
          <Icon aria-hidden strokeWidth={1.5} className="size-5 text-fg-muted" />
          <span className="sr-only">{fix.kindLabel}</span>
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="text-lg font-semibold tracking-tight" data-effect-figure="">
            {measured ? measured.label : <EffectValue effect={fix.effect} gain={fix.gain} />}
          </p>
          {today ? (
            <p className="text-sm text-fg-muted tabular-nums" data-today-figure="">
              {today.display} {today.caption}
            </p>
          ) : null}
          {caption ? <p className="text-xs text-fg-subtle tabular-nums">{caption}</p> : null}
          {today ? <p className="text-xs text-fg-subtle">Today, before the fix</p> : null}
          {fix.evidence ? (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-xs">
              <EvidenceValue evidence={fix.evidence} className="font-medium" />
              <span className="text-fg-subtle tabular-nums">{fix.evidence.detail}</span>
            </p>
          ) : null}
        </div>
      </div>
      {measured ? null : <PossibleEffect fix={fix} />}
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </section>
  );
}

/** What a fix can gain in tasks, drawn as its issue's panel draws it. */
function PossibleEffect({ fix }: { fix: Fix }) {
  if (!fix.taskGain) return null;
  const { tested } = fix.taskGain;
  return (
    <div className="flex flex-col gap-3 border-t border-line pt-3" data-possible-effect="">
      <GainVisual gain={fix.taskGain} />
      <p className="text-xs text-fg-subtle">
        {tested
          ? `An estimate from past runs: the fix solved ${tested.solved} of ${tested.of} failed requests. Ratel measures the real change once it ships.`
          : "An estimate, if the fix works every time. Ratel measures it once the fix ships."}
      </p>
    </div>
  );
}

/**
 * Proven fixes (`sessionIssues`), one box from top to bottom: the fix itself, the instructions for a
 * coding agent with their copy button and how to paste them, its effect side by side, then
 * what to do with it. An applied fix has no instructions; it reads its measurement.
 */
function ProvenHero({
  fix,
  actions,
  projectId,
}: {
  fix: Fix;
  actions: ReactNode;
  projectId?: string;
}) {
  const Icon = FIX_KIND_ICONS[fix.kind];
  const measured = fix.detail.source === "session" ? (fix.detail.measured ?? null) : null;
  const today =
    fix.effect || measured
      ? null
      : (fix.issues.find((issue) => issue.figure !== null)?.figure ?? null);
  const instructions =
    fix.actions.copy && fix.source !== "rewrite" && fix.status !== "applied"
      ? fix.actions.copy
      : null;
  return (
    <section
      aria-label="What it does"
      className="flex flex-col gap-4 rounded-lg border border-line bg-raised p-4"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-line bg-app">
          <Icon aria-hidden strokeWidth={1.5} className="size-5 text-fg-muted" />
          <span className="sr-only">{fix.kindLabel}</span>
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="text-lg font-semibold tracking-tight text-fg" data-fix-title="">
            {fix.title}
          </p>
          {fix.evidence ? (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-xs">
              <EvidenceValue evidence={fix.evidence} className="font-medium" />
              <span className="text-fg-subtle tabular-nums">{fix.evidence.detail}</span>
            </p>
          ) : null}
        </div>
      </div>
      {instructions ? (
        <AgentInstructions
          text={instructions.text}
          label={instructions.label}
          projectId={projectId}
        />
      ) : null}
      <div className="flex flex-col gap-1 border-t border-line pt-3" data-effect-figure="">
        {measured ? (
          <p className="text-ui text-fg">{measured.label}</p>
        ) : today ? (
          <>
            <p className="text-ui text-fg tabular-nums" data-today-figure="">
              {today.display} {today.caption}
            </p>
            <p className="text-xs text-fg-subtle">Today, before the fix</p>
          </>
        ) : (
          <>
            <EffectList effect={fix.effect} gain={fix.gain} />
            {fix.source === "hallucination" && fix.effect?.detail ? (
              <p className="text-xs text-fg-subtle tabular-nums">{fix.effect.detail}</p>
            ) : null}
          </>
        )}
      </div>
      {measured ? null : <PossibleEffect fix={fix} />}
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </section>
  );
}

/** A rewrite's searchable description before and after, with the change marked in each; once applied, the after is now. */
function BeforeAfter({ detail, applied }: { detail: RewriteDetail; applied: boolean }) {
  const { row } = detail;
  return (
    <DetailSection title="Searchable description">
      <div className="flex flex-col gap-2" data-diff="">
        <figure className="flex flex-col gap-1 rounded-lg border border-line px-3 py-2.5">
          <figcaption className="text-xs text-fg-subtle">{applied ? "Before" : "Now"}</figcaption>
          <p className="text-sm leading-6 text-fg-muted">
            {row.spans.map((span, index) =>
              span.op === "added" ? null : span.op === "same" ? (
                <span key={index}>{span.text}</span>
              ) : (
                <del key={index} className="rounded-sm bg-danger-subtle px-0.5 text-fg-muted">
                  {span.text}
                </del>
              ),
            )}
          </p>
        </figure>
        <figure className="flex flex-col gap-1 rounded-lg border border-line-strong bg-raised px-3 py-2.5">
          <figcaption className="flex items-center gap-2 text-xs text-fg-subtle">
            <span className="flex-1">{applied ? "Now, applied" : "After the rewrite"}</span>
            <CopyButton text={row.proposed} label="Copy the new description" />
          </figcaption>
          <p className="text-sm leading-6 text-fg-muted">
            {row.spans.map((span, index) =>
              span.op === "removed" ? null : span.op === "same" ? (
                <span key={index}>{span.text}</span>
              ) : (
                <ins
                  key={index}
                  className="rounded-sm bg-success-subtle px-0.5 text-fg no-underline"
                >
                  {span.text}
                </ins>
              ),
            )}
          </p>
        </figure>
        {row.rationale ? <p className="text-xs text-fg-subtle">{row.rationale}</p> : null}
        {detail.caveat ? (
          <p className="flex items-start gap-2 text-xs text-fg-muted" data-caveat="runtime">
            <span aria-hidden className="mt-1 size-1.5 shrink-0 rounded-full bg-warning" />
            {detail.caveat}
          </p>
        ) : null}
      </div>
    </DetailSection>
  );
}

const LINK =
  "inline-flex shrink-0 items-center gap-1 rounded-md text-xs text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus";

/** Issues listed before "And N more": the worst ones, which the list is ordered by. */
const ISSUES_SHOWN = 3;

/** The issues it resolves as compact rows, each opening on Agent health; without one, the source's own why. */
function IssuesSection({ fix }: { fix: Fix }) {
  if (fix.issues.length === 0) {
    const lines =
      fix.detail.source === "craft" && fix.detail.why.length > 0 ? fix.detail.why : [fix.why];
    return (
      <DetailSection title="Why">
        <ul className="flex flex-col gap-1">
          {lines.map((line) => (
            <li key={line} className="text-ui text-fg-muted tabular-nums">
              {line}
            </li>
          ))}
        </ul>
      </DetailSection>
    );
  }
  const shown = fix.issues.slice(0, ISSUES_SHOWN);
  const hidden = fix.issues.slice(ISSUES_SHOWN);
  const more = hidden.length;
  // The rest are listed where they come from: Agent health's own there, session issues on Session issues.
  const health = hidden.find((issue) => !issue.problemId);
  const moreHref = health
    ? issueListHref(health.href)
    : hidden[0]
      ? sessionIssueListHref(hidden[0].href)
      : null;
  return (
    <DetailSection
      title={
        fix.issues.length === 1
          ? "The issue it resolves"
          : `The ${fix.issues.length} issues it resolves`
      }
    >
      <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line">
        {shown.map((issue) => (
          <li key={issue.id}>
            <Link
              href={issue.href}
              className="group flex min-h-10 items-center gap-2.5 px-3 py-2 outline-none transition-colors duration-120 hover:bg-hover focus-visible:bg-hover focus-visible:shadow-[inset_2px_0_0_var(--ds-focus)]"
            >
              <NounIcon noun="issue" />
              {/* The title, and its sentence on one quiet line: two issues of one kind stay apart by their tools. */}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-ui text-fg">{issue.title}</span>
                <span className="truncate text-xs text-fg-subtle">{issue.claim}</span>
              </span>
              {issue.figure ? (
                <span className="shrink-0 text-xs whitespace-nowrap tabular-nums">
                  <span className="font-medium text-fg">{issue.figure.display}</span>{" "}
                  <span className="text-fg-subtle">{issue.figure.caption}</span>
                </span>
              ) : null}
              <ArrowUpRight
                aria-hidden
                className="size-3.5 shrink-0 text-fg-subtle group-hover:text-fg"
              />
              <span className="sr-only">
                {issue.problemId ? "Open in Session issues" : "Open in Agent health"}
              </span>
            </Link>
          </li>
        ))}
        {more > 0 && moreHref ? (
          <li className="px-3 py-2">
            {/* The others are where they come from, worst first, like these. */}
            <Link
              href={moreHref}
              className={LINK}
              data-fix-more-issues={health ? "health" : "session"}
            >
              And {more} more {more === 1 ? "issue" : "issues"} in{" "}
              {health ? "Agent health" : "Session issues"}
              <ArrowUpRight aria-hidden className="size-3" />
            </Link>
          </li>
        ) : null}
      </ul>
    </DetailSection>
  );
}

/** A drafted change: its small drawing, the steps on your side, and the code to ship. */
function CraftChange({
  fix,
  detail,
  short,
}: {
  fix: Fix;
  detail: CraftDetail;
  /** The sentence and the steps; the tool's definition waits behind a fold (`sessionIssues`). */
  short: boolean;
}) {
  const code = detail.crafted.map((tool) => (
    <CodeBlock
      key={tool.name}
      caption={tool.name}
      samples={[
        { label: "JSON", code: tool.json },
        { label: "TypeScript", code: tool.typescript },
        { label: "Python", code: tool.python },
      ]}
    />
  ));
  if (short)
    return (
      <DetailSection title="The change">
        <p className="text-ui font-medium text-fg" data-fix-change-lead="">
          {detail.plain || `${fix.kindLabel}, as it changes your agent's calls.`}
        </p>
        <Steps steps={detail.change} />
        {code.length > 0 ? (
          <Disclosure
            title={code.length === 1 ? "The new tool" : "The new tools"}
            hint="its definition and code"
          >
            <div className="flex flex-col gap-3">{code}</div>
          </Disclosure>
        ) : null}
      </DetailSection>
    );
  return (
    <DetailSection title="The change">
      <div
        className="flex items-center gap-4 rounded-lg border border-line px-4 py-3"
        data-fix-motion=""
      >
        <style>{KIND_MOTION_STYLES}</style>
        <KindMotion kind={detail.craftKind} />
        <p className="text-xs text-fg-subtle">
          {detail.plain || `${fix.kindLabel}, as it changes your agent's calls.`}
        </p>
      </div>
      <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-ui text-pretty text-fg-muted marker:text-fg-subtle marker:tabular-nums">
        {detail.change.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {code}
    </DetailSection>
  );
}

/** A session issue's own numbers, as Session issues shows them: sessions, calls, tool time, and model cost when it is known. */
function SessionFigures({
  figures,
  bare = false,
}: {
  figures: SessionIssueDetail["figures"];
  bare?: boolean;
}) {
  if (figures.length === 0) return null;
  const list = (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-fix-session-figures={figures.length}>
      {figures.map((figure) => (
        <div
          key={figure.label}
          className="flex flex-col gap-0.5 rounded-md border border-line px-3 py-2"
        >
          <dt className="text-xs text-fg-subtle">{figure.label}</dt>
          <dd className="text-sm font-medium text-fg tabular-nums">{figure.value}</dd>
        </div>
      ))}
    </dl>
  );
  return bare ? list : <DetailSection title="Its numbers">{list}</DetailSection>;
}

/** A change's steps, numbered. */
function Steps({ steps }: { steps: readonly string[] }) {
  if (steps.length === 0) return null;
  return (
    <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-ui text-fg-muted marker:text-fg-subtle">
      {steps.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ol>
  );
}

/**
 * One suggestion, short (`sessionIssues`): the change in a sentence and its steps. Why it holds (the
 * rule, the number that should drop, the proof in the traces and what no trace can show) is one
 * fold, closed.
 */
function ShortSuggestion({ suggestion }: { suggestion: SessionSuggestion }) {
  const unproven = suggestion.unproven ?? [];
  return (
    <div className="flex flex-col gap-2" data-fix-suggestion={suggestion.basis}>
      <p className="text-ui font-medium text-fg" data-fix-change-lead="">
        {suggestion.what}
      </p>
      <Steps steps={suggestion.steps} />
      <Disclosure title="Why this change" hint="the rule, the proof and what to watch">
        <dl className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs">
          <div className="contents">
            <dt className="text-fg-subtle">The rule</dt>
            <dd className="text-fg-muted">{suggestion.rule}</dd>
          </div>
          {suggestion.basis === "cause" && suggestion.proof ? (
            <div className="contents">
              <dt className="text-fg-subtle">In your traces</dt>
              <dd className="text-fg-muted tabular-nums" data-fix-proof="">
                {suggestion.proof}
              </dd>
            </div>
          ) : null}
          {suggestion.basis === "model" ? (
            <div className="contents">
              <dt className="text-fg-subtle">Picked by</dt>
              <dd className="text-fg-muted">
                A decision model, from the error&apos;s words: the rules could not tell what kind of
                error this is.
              </dd>
            </div>
          ) : null}
          <div className="contents">
            <dt className="text-fg-subtle">Should drop</dt>
            <dd className="text-fg-muted tabular-nums" data-fix-watch="">
              {suggestion.watch}
            </dd>
          </div>
          {unproven.length > 0 ? (
            <div className="contents" data-fix-unproven="">
              <dt className="text-fg-subtle">Not in traces</dt>
              <dd className="text-fg-muted">
                <ul className="flex list-disc flex-col gap-1 pl-4">
                  {unproven.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </dd>
            </div>
          ) : null}
        </dl>
      </Disclosure>
    </div>
  );
}

/** One suggestion: the change in a sentence, its steps, the rule behind it and the number that should drop. */
function Suggestion({ suggestion, lead }: { suggestion: SessionSuggestion; lead: boolean }) {
  return (
    <div className="flex flex-col gap-2" data-fix-suggestion={suggestion.basis}>
      <p className={lead ? "text-ui font-medium text-fg" : "text-ui text-fg"}>{suggestion.what}</p>
      <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-ui text-pretty text-fg-muted marker:text-fg-subtle marker:tabular-nums">
        {suggestion.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <dl className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-lg border border-line px-3 py-2 text-xs">
        {lead ? (
          <div className="contents">
            <dt className="text-fg-subtle">The rule</dt>
            <dd className="text-fg-muted">{suggestion.rule}</dd>
          </div>
        ) : null}
        <div className="contents">
          <dt className="text-fg-subtle">Should drop</dt>
          <dd className="text-fg-muted tabular-nums" data-fix-watch="">
            {suggestion.watch}
          </dd>
        </div>
      </dl>
      {suggestion.basis === "model" ? (
        <p className="text-xs text-fg-subtle">
          The rules could not tell what kind of error this is. A decision model picked the kind of
          fix from the error&apos;s words.
        </p>
      ) : null}
      {suggestion.basis === "cause" && suggestion.proof ? (
        <p className="text-xs text-fg-muted" data-fix-proof="">
          <span className="font-medium text-fg">Already holds in your traces.</span>{" "}
          {suggestion.proof}
        </p>
      ) : null}
      {suggestion.unproven && suggestion.unproven.length > 0 ? (
        <div className="flex flex-col gap-1 text-xs text-fg-subtle" data-fix-unproven="">
          <p className="font-medium">Not provable from traces</p>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {suggestion.unproven.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** A hallucination's fix: the change, how to know it worked, and the conversations that prove it. */
function HallucinationChange({ detail }: { detail: HallucinationDetail }) {
  return (
    <>
      <DetailSection title="The change">
        <p className="text-ui font-medium wrap-anywhere text-fg" data-fix-change-lead="">
          {detail.change}
        </p>
        <Steps steps={detail.steps} />
      </DetailSection>
      <DetailSection title="Where it happens in your agent">
        <ul
          className="divide-y divide-line overflow-hidden rounded-lg border border-line"
          data-fix-places={detail.places.length}
        >
          {detail.places.map((place) => (
            <li
              key={`${place.tool}:${place.change}`}
              className="flex items-start justify-between gap-3 px-3 py-2"
            >
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-mono text-xs wrap-anywhere text-fg">{place.tool}</span>
                <span className="text-xs wrap-anywhere text-fg-muted">{place.change}</span>
              </span>
              <span className="shrink-0 text-xs text-fg-subtle tabular-nums">
                {place.occurrences === 1 ? "1 time" : `${formatCount(place.occurrences)} times`}
              </span>
            </li>
          ))}
        </ul>
      </DetailSection>
      <DetailSection title="Test it">
        <p className="text-ui wrap-anywhere text-fg-muted">{detail.test}</p>
        <ol
          className="divide-y divide-line overflow-hidden rounded-lg border border-line"
          data-fix-cases={detail.cases.length}
        >
          {detail.cases.map((one) => (
            <li key={one.turnId} className="flex flex-col gap-2 px-3 py-2.5 text-xs">
              <dl className="grid grid-cols-[5rem_minmax(0,1fr)] gap-x-3 gap-y-1">
                {one.ask ? (
                  <>
                    <dt className="text-fg-subtle">Request</dt>
                    <dd className="wrap-anywhere text-fg">{one.ask}</dd>
                  </>
                ) : null}
                <dt className="text-fg-subtle">Happened</dt>
                <dd className="wrap-anywhere text-fg">{one.got}</dd>
                <dt className="text-fg-subtle">Should be</dt>
                <dd className="wrap-anywhere text-fg">{one.want}</dd>
              </dl>
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-fg-subtle">
                  <span className="font-mono">{one.tool}</span> · {one.kind}
                </span>
                <Link href={one.href} prefetch={false} className={LINK}>
                  Open in Traces
                  <ArrowUpRight aria-hidden className="size-3" />
                </Link>
              </span>
            </li>
          ))}
        </ol>
      </DetailSection>
    </>
  );
}

/** A session issue's fix: what to change, written from the issue's own numbers and what its error says. */
function SuggestedChange({
  suggestions,
  caveat,
  short,
}: {
  suggestions: readonly SessionSuggestion[];
  caveat: string | null;
  /** The lead suggestion alone, short (`sessionIssues`); the others the same change covers are counted, not spelled out. */
  short: boolean;
}) {
  const [lead, ...rest] = suggestions;
  if (!lead) return null;
  if (short)
    return (
      <DetailSection title="The change">
        <ShortSuggestion suggestion={lead} />
        {rest.length > 0 ? (
          <Disclosure
            title={`It also covers ${rest.length} more ${rest.length === 1 ? "issue" : "issues"}`}
          >
            <div className="flex flex-col gap-3" data-fix-suggestions-also={rest.length}>
              {rest.map((suggestion) => (
                <ShortSuggestion key={suggestion.what} suggestion={suggestion} />
              ))}
            </div>
          </Disclosure>
        ) : null}
        {caveat ? (
          <p className="flex items-start gap-2 text-xs text-fg-muted">
            <span aria-hidden className="mt-1 size-1.5 shrink-0 rounded-full bg-warning" />
            {caveat}
          </p>
        ) : null}
      </DetailSection>
    );
  return (
    <DetailSection title="The change">
      <Suggestion suggestion={lead} lead />
      {rest.length > 0 ? (
        <div
          className="flex flex-col gap-3 border-t border-line pt-3"
          data-fix-suggestions-also={rest.length}
        >
          <p className="text-xs text-fg-subtle">The same change also covers</p>
          {rest.map((suggestion) => (
            <Suggestion key={suggestion.what} suggestion={suggestion} lead={false} />
          ))}
        </div>
      ) : null}
      {caveat ? (
        <p className="flex items-start gap-2 text-xs text-fg-muted">
          <span aria-hidden className="mt-1 size-1.5 shrink-0 rounded-full bg-warning" />
          {caveat}
        </p>
      ) : null}
    </DetailSection>
  );
}

/** What Session issues adds to a fix another source opened: the sessions' numbers, and what they ask for. */
function SessionEvidence({ session, short }: { session: FixSessionEvidence; short: boolean }) {
  const lead = session.suggestions[0];
  return (
    <DetailSection title="What the sessions show">
      <SessionFigures figures={session.figures} bare />
      {/* Short (`sessionIssues`): the change above already says what to do; the sessions' own words wait in a fold. */}
      {lead && short ? (
        <Disclosure title="What the sessions ask for">
          <ShortSuggestion suggestion={lead} />
        </Disclosure>
      ) : lead ? (
        <Suggestion suggestion={lead} lead={false} />
      ) : null}
    </DetailSection>
  );
}

/** A fix an issue asks for, or an intent's own: the change it names, made in your agent, tool server or skills. */
/** What Ratel's agent found behind its fix: the cause, its check, who wrote it, and its investigation. */
function AgentFinding({ agent }: { agent: AgentFixFinding }) {
  return (
    <DetailSection title="Cause">
      <div className="flex flex-col gap-1.5" data-agent-fix-finding="">
        <p className="text-ui text-fg">{agent.cause}</p>
        <p className="text-xs text-fg-muted tabular-nums">
          {agent.check.charAt(0).toUpperCase() + agent.check.slice(1)}.
        </p>
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-fg-subtle">
          <span data-finding-mark="">{agent.mark}</span>
          <Link
            href={agent.investigation.href}
            prefetch={false}
            className={LINK}
            data-finding-investigation={agent.investigation.threadId}
          >
            {agent.investigation.label}
            <ArrowUpRight aria-hidden className="size-3" />
          </Link>
        </p>
      </div>
    </DetailSection>
  );
}

function IssueChange({ detail }: { detail: Pick<IssueDetail, "changes" | "caveat"> }) {
  return (
    <DetailSection title="The change">
      <ul className="flex flex-col gap-1.5">
        {detail.changes.map((change) => (
          <li key={change} className="text-sm leading-5 text-pretty text-fg">
            {change}
          </li>
        ))}
      </ul>
      {detail.caveat ? (
        <p className="flex items-start gap-2 text-xs text-fg-muted">
          <span aria-hidden className="mt-1 size-1.5 shrink-0 rounded-full bg-warning" />
          {detail.caveat}
        </p>
      ) : null}
    </DetailSection>
  );
}

const REPLAY: Record<
  "better" | "same" | "worse",
  { tone: "success" | "neutral" | "warning"; label: string }
> = {
  better: { tone: "success", label: "Better in a replay of past searches" },
  same: { tone: "neutral", label: "No clear change in a replay of past searches" },
  worse: { tone: "warning", label: "Worse in a replay of past searches" },
};

/** The specialist's numbers: how the effect adds up, the facts it stands on, and the tools as declared today. */
function CraftDetails({ detail, fix }: { detail: CraftDetail; fix: Fix }) {
  const worth = detail.worth.filter(
    (chip) => chip.icon === "tokens" || chip.icon === "cost" || chip.icon === "time",
  );
  const hasWorth = worth.length > 0 || detail.replay !== null;
  if (!hasWorth && detail.facts.length === 0 && detail.sources.length === 0) return null;
  return (
    <Disclosure
      title="Details"
      hint="How it adds up, and the tools today"
      className="border-t border-line pt-3"
    >
      <div className="flex flex-col gap-5">
        {hasWorth ? (
          <DetailSection title="How it adds up">
            {worth.length > 0 ? (
              <p className="text-ui tabular-nums">
                <EffectValue effect={fix.effect} gain={fix.gain} />
              </p>
            ) : null}
            {detail.replay ? (
              <StatusDot
                tone={REPLAY[detail.replay.verdict].tone}
                label={REPLAY[detail.replay.verdict].label}
              />
            ) : null}
          </DetailSection>
        ) : null}
        {detail.facts.length > 0 ? (
          <DetailSection title="What it stands on">
            <dl className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-4 gap-y-1 text-ui">
              {detail.facts.map((fact) => (
                <div key={`${fact.label}:${fact.value}`} className="contents">
                  <dt className="text-fg-subtle">{capitalize(fact.label)}</dt>
                  <dd className="min-w-0 break-words text-fg-muted tabular-nums">{fact.value}</dd>
                </div>
              ))}
            </dl>
          </DetailSection>
        ) : null}
        {detail.sources.length > 0 ? (
          <DetailSection title="Tools today">
            <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line">
              {detail.sources.map((tool) => (
                <li key={tool.id} className="flex flex-col gap-0.5 px-3 py-2">
                  <span className="font-mono text-xs text-fg">{tool.name}</span>
                  {tool.description ? (
                    <span className="line-clamp-3 text-xs text-fg-muted">{tool.description}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </DetailSection>
        ) : null}
      </div>
    </Disclosure>
  );
}

/** Agent health's issue list, from one issue's link (`/health#signal-<id>`). */
function issueListHref(issueHref: string): string {
  return issueHref.replace(/#.*$/, "");
}

/** The Session issues list, from one issue's link (the page with that issue's Panel open). */
function sessionIssueListHref(issueHref: string): string {
  const [path = "", query = ""] = issueHref.split("?");
  const params = new URLSearchParams(query);
  params.delete("peek");
  const rest = params.toString();
  return rest ? `${path}?${rest}` : path;
}

function capitalize(text: string): string {
  return text.length > 0 ? `${text[0]!.toUpperCase()}${text.slice(1)}` : text;
}
