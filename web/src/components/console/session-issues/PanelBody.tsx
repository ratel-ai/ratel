import { Badge } from "@ratel/design-system/badge";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { Disclosure } from "@ratel/design-system/disclosure";
import { ToolPin } from "@ratel/design-system/entity";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { AskAboutIssue } from "@/components/console/agent/AskAboutIssue";
import { CopyChangeButton } from "@/components/console/fixes/CopyChangeButton";
import { agentHref } from "@/lib/agents/paths";
import {
  causeSentence,
  ruledOutSentence,
  secondCauseSentence,
  TIER_LABELS,
  tierMeaning,
  timeToolsSentence,
} from "@/lib/readings/trace-problems/cause-copy";
import {
  type AfterError,
  afterErrorParts,
  ERROR_CLASS_LABELS,
  type ErrorReading,
  errorExplanation,
  issueAfterError,
  issueErrorReading,
  problemSummary,
  SEVERITY_LABELS,
} from "@/lib/readings/trace-problems/copy";
import type { IssueEvidence } from "@/lib/readings/trace-problems/evidence";
import { fixProof } from "@/lib/readings/trace-problems/proof";
import type { ProblemExample } from "@/lib/readings/trace-problems/types";
import {
  formatCompact,
  formatDuration,
  formatInteger,
  formatPercent,
  formatRelativeTime,
  formatTimestamp,
  shortId,
} from "@/lib/synthesis/traces/v2/format";
import { targetValue } from "@/lib/views/fixes/target-format";
import {
  type CheckCounts,
  checkSentence,
  clipWords,
  findingMark,
  findingMarkWords,
  INVESTIGATION_LINK,
  type ShownFinding,
  wordCount,
} from "@/lib/views/health/issue-judge/shown";
import { askAboutIssueText } from "@/lib/views/health/session-issues/ask-agent";
import type { IssueFixLink } from "@/lib/views/health/session-issues/fix-links";
import { investigatePrompt } from "@/lib/views/health/session-issues/investigate-prompt";
import type { BurstRow, IssueRow } from "@/lib/views/health/session-issues/page-model";
import { issueSessionHref } from "@/lib/views/health/session-issues/paths";
import type { HealthIssueRow, HealthMatch } from "@/lib/views/health/session-issues/signal-rows";
import { catalogToolHref } from "@/lib/views/tasks/paths";
import { formatArgBytes, plural, TOKENS_ESTIMATED, TOKENS_MEASURED } from "./copy";

/**
 * What the Panel says about one issue or one error: what happened, its
 * evidence, its fix when one is known without code, when it came in bursts, and up to five sessions to open. Plain
 * components (no hooks), so the rendered test reads them without the Panel.
 */

const LINK =
  "rounded-sm text-fg outline-none underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-focus";

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium text-fg-subtle">{title}</h3>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-md border border-line px-3 py-2">
      <dt className="text-xs text-fg-subtle">{label}</dt>
      <dd className="text-sm font-medium text-fg tabular-nums">{children}</dd>
    </div>
  );
}

function Tools({ projectId, toolIds }: { projectId: string; toolIds: readonly string[] }) {
  return (
    <p className="flex flex-wrap items-center gap-1.5">
      {toolIds.map((toolId) => (
        <ToolPin
          key={toolId}
          name={toolId}
          href={catalogToolHref(projectId, toolId)}
          className="max-w-60"
        />
      ))}
    </p>
  );
}

/**
 * The way to see the issue happen: its newest session, with the issue's calls
 * marked among the calls around them, each opening its raw event.
 */
function SeeIt({
  projectId,
  examples,
  issueId,
  days,
}: {
  projectId: string;
  examples: readonly ProblemExample[];
  issueId: string;
  days: number;
}) {
  const newest = examples[0];
  if (!newest) return null;
  return (
    <Link
      href={issueSessionHref(projectId, newest.sessionId, { issue: issueId, days, at: newest.at })}
      className={`${buttonVariants({ variant: "primary", size: "sm" })} self-start`}
      data-issue-see-it=""
    >
      See it in a trace
      <ArrowRight aria-hidden />
    </Link>
  );
}

/** The error an issue is about: what kind it is, its message with the ids taken out, and what that means. */
function ErrorText({ reading }: { reading: ErrorReading }) {
  const { error } = reading;
  return (
    <Block title="Error">
      <p className="flex flex-wrap items-center gap-1.5">
        <Badge>{ERROR_CLASS_LABELS[error.errorClass]}</Badge>
        {error.noDetail ? <Badge tone="warning">No detail</Badge> : null}
      </p>
      {error.template ? (
        <p className="font-mono text-ui break-words text-fg">{error.template}</p>
      ) : null}
      <p
        className="text-sm text-fg"
        data-error-explanation={error.noDetail ? "no-detail" : error.errorClass}
      >
        {errorExplanation(reading)}
      </p>
    </Block>
  );
}

/**
 * What the traces hold about an error beyond its message: what the failed
 * calls carried next to the calls of the same tool that worked (a size far
 * off points at a field too long or missing), and when it was first and last
 * seen. A bare code says so: there is nothing more to show.
 */
function ErrorDetail({
  noDetail,
  failedArgsBytes,
  workedArgsBytes,
  firstSeenAt,
  lastSeenAt,
}: {
  noDetail: boolean;
  failedArgsBytes: number | null;
  workedArgsBytes: number | null;
  firstSeenAt: number;
  lastSeenAt: number;
}) {
  return (
    <Block title="What the traces hold">
      <dl className="flex flex-col" data-error-detail={noDetail ? "no-detail" : "detail"}>
        {failedArgsBytes !== null ? (
          <div className="flex items-baseline justify-between gap-3 border-b border-line py-2 text-ui first:pt-0">
            <dt className="text-fg-muted">Arguments of the failed calls</dt>
            <dd className="text-right text-fg tabular-nums" data-error-args={failedArgsBytes}>
              {formatArgBytes(failedArgsBytes)}
              {workedArgsBytes !== null ? (
                <span className="text-fg-muted">
                  , where the calls that worked sent {formatArgBytes(workedArgsBytes)}
                </span>
              ) : null}
            </dd>
          </div>
        ) : null}
        <div className="flex items-baseline justify-between gap-3 border-b border-line py-2 text-ui first:pt-0">
          <dt className="text-fg-muted">First seen</dt>
          <dd className="text-fg tabular-nums">{formatTimestamp(new Date(firstSeenAt))}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-3 py-2 text-ui first:pt-0">
          <dt className="text-fg-muted">Last seen</dt>
          <dd className="text-fg tabular-nums">{formatTimestamp(new Date(lastSeenAt))}</dd>
        </div>
      </dl>
      {noDetail ? (
        <p className="text-ui text-fg-muted">
          No more detail: the tool sent only this code, and the traces hold nothing else about why
          it failed.
        </p>
      ) : null}
    </Block>
  );
}

/** What the agent did after the failures: each way it went, with how many and what share. */
function AfterErrorList({ after, total }: { after: AfterError; total: number }) {
  const parts = afterErrorParts(after);
  if (parts.length === 0 || total === 0) return null;
  return (
    <Block title="What the agent did next">
      <ul className="flex flex-col" data-after-error={parts.length}>
        {parts.map((part) => (
          <li
            key={part.label}
            className="flex items-baseline justify-between gap-3 border-b border-line py-2 text-ui first:pt-0 last:border-b-0"
          >
            <span className="text-fg">{part.label}</span>
            <span className="shrink-0 text-fg-muted tabular-nums">
              {formatInteger(part.count)}{" "}
              <span className="text-fg-subtle">({formatPercent(part.count / total)})</span>
            </span>
          </li>
        ))}
      </ul>
    </Block>
  );
}

function Bursts({ bursts, total }: { bursts: readonly BurstRow[]; total: number }) {
  if (bursts.length === 0) return null;
  return (
    <Block
      title={
        total > bursts.length
          ? `Bursts (newest ${bursts.length} of ${formatInteger(total)})`
          : "Bursts"
      }
    >
      <ul className="flex flex-col" data-issue-bursts={total}>
        {bursts.map((burst) => (
          <li
            key={burst.startAt}
            className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-line py-2 text-ui first:pt-0 last:border-b-0"
          >
            <span className="text-fg tabular-nums">
              {formatTimestamp(new Date(burst.startAt))}, for{" "}
              {formatDuration(burst.endAt - burst.startAt)}
            </span>
            <span className="text-fg-muted tabular-nums">
              {plural(burst.errors, "error")} in {plural(burst.sessions, "session")}
            </span>
          </li>
        ))}
      </ul>
    </Block>
  );
}

/** Up to five sessions the issue was seen in; each opens with the issue's calls marked (`?issue=`). */
function Sessions({
  projectId,
  examples,
  issueId,
  days,
  now,
}: {
  projectId: string;
  examples: readonly ProblemExample[];
  issueId: string;
  days: number;
  now: string;
}) {
  if (examples.length === 0) return null;
  return (
    <Block title="Sessions">
      <ul className="flex flex-col" data-issue-sessions={examples.length}>
        {examples.map((example) => (
          <li
            key={example.sessionId}
            className="flex items-baseline justify-between gap-3 border-b border-line py-2 text-ui first:pt-0 last:border-b-0"
          >
            <Link
              href={issueSessionHref(projectId, example.sessionId, {
                issue: issueId,
                days,
                at: example.at,
              })}
              className={`${LINK} min-w-0 truncate font-mono`}
            >
              {shortId(example.sessionId, 18, 6)}
            </Link>
            <span className="shrink-0 text-fg-muted tabular-nums">
              {plural(example.calls, "call")},{" "}
              <time title={formatTimestamp(new Date(example.at))}>
                {formatRelativeTime(new Date(example.at), now)}
              </time>
            </span>
          </li>
        ))}
      </ul>
    </Block>
  );
}

/** Tokens, "≈" first when estimated (no model calls in the window): how they were found is in the title. */
function Tokens({ tokens, measured }: { tokens: number; measured: boolean }) {
  if (tokens <= 0) return <>None</>;
  return (
    <span
      title={measured ? TOKENS_MEASURED : TOKENS_ESTIMATED}
    >{`${measured ? "" : "≈ "}${formatCompact(tokens)}`}</span>
  );
}

/** What the issue is shown on, each read from the traces. */
/**
 * How sure the cause is, the cause where one holds, and what was ruled out.
 * Absent on an analysis that read no tier (evidence not required).
 */
function CauseBlock({ issue, working }: { issue: IssueRow; working: boolean }) {
  if (!issue.tier) return null;
  const tier = working ? "verified" : issue.tier;
  const cause = tier === "hypothesis" ? null : (issue.cause?.cause ?? null);
  const out = issue.cause?.ruledOut ?? [];
  // Where time is the cause: the tools that time goes to.
  const timeTools = cause?.kind === "tool_time" ? timeToolsSentence(issue.cause?.facts) : null;
  // Read with coverage: the cause of the runs the first leaves out.
  const second = cause ? secondCauseSentence(issue, issue.cause?.facts) : null;
  return (
    <Block title="Cause">
      <p className="text-sm text-fg" data-issue-tier={tier}>
        <span className="font-medium">{TIER_LABELS[tier]}.</span>{" "}
        {tierMeaning(tier, cause !== null)}
      </p>
      {cause ? (
        <p className="text-sm text-fg" data-issue-cause={cause.kind}>
          {causeSentence(issue, cause)}
        </p>
      ) : null}
      {cause && timeTools ? (
        <p className="text-sm text-fg" data-issue-cause-tools>
          {timeTools}
        </p>
      ) : null}
      {second ? (
        <p className="text-sm text-fg" data-issue-second-cause>
          {second}
        </p>
      ) : null}
      {out.length > 0 ? (
        <Disclosure title="Ruled out">
          <ul className="flex flex-col pt-2" data-issue-ruled-out={out.length}>
            {out.map((entry) => (
              <li
                key={`${entry.kind}|${entry.toolId ?? ""}|${entry.value ?? ""}|${entry.calls ?? ""}`}
                className="border-b border-line py-1.5 text-ui text-fg first:pt-0 last:border-b-0"
              >
                {ruledOutSentence(issue, entry)}
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </Block>
  );
}

function Evidence({ evidence, proof }: { evidence: IssueEvidence; proof: string | null }) {
  const { target } = evidence;
  const rows: { label: string; value: ReactNode }[] = [
    { label: "Where", value: evidence.scope },
    { label: "What it cost", value: evidence.effect },
    { label: "What traces show", value: evidence.cause },
    { label: "Compared with", value: evidence.control },
    ...(proof ? [{ label: "Where it works", value: proof }] : []),
    {
      label: "Number to watch",
      value: `${target.measure}: ${targetValue(target.now, target.unit)} now.`,
    },
  ];
  // Closed by default: the Panel leads with what happened; the evidence is one click away.
  return (
    <Disclosure title="Evidence">
      <dl className="flex flex-col pt-2" data-issue-evidence="">
        {rows.map((row) => (
          <div
            key={row.label}
            className="grid grid-cols-[9rem_1fr] gap-3 border-b border-line py-1.5 text-ui first:pt-0 last:border-b-0"
          >
            <dt className="text-fg-subtle">{row.label}</dt>
            <dd className="text-fg">{row.value}</dd>
          </div>
        ))}
      </dl>
    </Disclosure>
  );
}

/** The sentence's first letter in capitals. */
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Who wrote the words above it: a model, whose cause was checked on the project's own traces.
 * A Project Agent finding (`sessionIssueAgent`) links to the investigation that found it.
 */
function FindingMark({ projectId, finding }: { projectId: string; finding: ShownFinding }) {
  return (
    <p className="text-xs text-fg-subtle" data-finding-mark="">
      {findingMark(finding)}
      {finding.agentThreadId ? (
        <>
          {" · "}
          <Link
            href={agentHref(projectId, finding.agentThreadId)}
            prefetch={false}
            className="rounded-sm text-fg-muted underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
            data-finding-investigation={finding.agentThreadId}
          >
            {INVESTIGATION_LINK}
          </Link>
        </>
      ) : null}
    </p>
  );
}

/**
 * What the issue judge found and proved, in full: the problem, the cause with the counts of its
 * check, and the fix with its steps, marked as written by Ratel's agent. In "Details".
 */
function FindingBlock({ projectId, finding }: { projectId: string; finding: ShownFinding }) {
  return (
    <Block title="Ratel's agent">
      <div className="flex flex-col gap-1.5" data-finding="">
        <p className="text-sm text-fg" data-finding-problem="">
          {finding.problem}
        </p>
        <p className="text-sm text-fg" data-finding-cause="">
          {finding.cause}
        </p>
        <p className="text-ui text-fg-muted tabular-nums" data-finding-counts="">
          {capital(checkSentence(finding.counts))}.
        </p>
        {finding.fix ? (
          <div className="flex flex-col gap-1" data-finding-fix="">
            <p className="text-sm text-fg">{finding.fix.what}</p>
            {finding.fix.steps.length > 0 ? (
              <ol className="list-decimal pl-5 text-ui text-fg">
                {finding.fix.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            ) : null}
          </div>
        ) : null}
        <FindingMark projectId={projectId} finding={finding} />
      </div>
    </Block>
  );
}

/** The issue's fix, when its whole change is known from what the project sent; otherwise its evidence, ready for an agent that can read the code. */
function NextStepBlock({
  issue,
  fix,
  proof,
}: {
  issue: IssueRow;
  fix: IssueFixLink | null;
  proof: string | null;
}) {
  if (fix) {
    return (
      <Block title="Fix">
        <p className="text-sm text-fg">{fix.title}.</p>
        <Link
          href={fix.href}
          prefetch={false}
          className={`${buttonVariants({ variant: "secondary", size: "sm" })} self-start`}
          data-issue-fix={fix.fixId}
        >
          Open the fix
          <ArrowUpRight aria-hidden className="size-3.5" />
        </Link>
      </Block>
    );
  }
  return (
    <Block title="Find the cause">
      <p className="text-ui text-fg-muted" data-issue-investigate="">
        Ratel does not see your code, so it suggests no change here. Copy the issue and its evidence
        for an agent that can read it.
      </p>
      <span className="self-start">
        <CopyChangeButton
          text={investigatePrompt(issue, proof)}
          label="Copy for your coding agent"
          size="sm"
          variant="secondary"
        />
      </span>
    </Block>
  );
}

export function IssuePanelBody({
  projectId,
  issue,
  days,
  now,
  tokensMeasured = false,
  fix = null,
  also = [],
  short,
}: {
  projectId: string;
  issue: IssueRow;
  /** The window the list was read over. */
  days: number;
  now: string;
  /** Tokens come from model calls, not from arguments. */
  tokensMeasured?: boolean;
  /** The issue's fix on Fixes; null when it has none open, or the fixes were not read. */
  fix?: IssueFixLink | null;
  /** Issues of Agent health that tell the same thing: named here, not listed as rows of their own. */
  also?: readonly HealthMatch[];
  /** The one list (`healthOneIssueList`): open on the problem, its importance and the next step; the rest in "Details". */
  short?: PanelImportance;
}) {
  const reading = issueErrorReading(issue);
  const after = issueAfterError(issue);
  const proof = fixProof(issue)?.text ?? null;
  const details = (
    <>
      <Tools projectId={projectId} toolIds={issue.toolIds} />
      <SeeIt projectId={projectId} examples={issue.examples} issueId={issue.id} days={days} />
      <Block title="What happened">
        <p className="text-sm text-fg">{problemSummary(issue)}</p>
      </Block>
      <CauseBlock issue={issue} working={fix?.working === true} />
      {issue.finding ? <FindingBlock projectId={projectId} finding={issue.finding} /> : null}
      {issue.evidence ? <Evidence evidence={issue.evidence} proof={proof} /> : null}
      <NextStepBlock issue={issue} fix={fix} proof={proof} />
      {also.length > 0 ? (
        <Block title="Agent health reports it too">
          <ul className="flex flex-col" data-issue-health-matches={also.length}>
            {also.map((match) => (
              <li
                key={match.signalId}
                className="flex items-baseline justify-between gap-3 border-b border-line py-1.5 text-ui first:pt-0 last:border-b-0"
              >
                <Link href={match.href} prefetch={false} className={`${LINK} min-w-0 truncate`}>
                  {match.title}
                </Link>
                <span className="shrink-0 text-xs text-fg-subtle">Open in Agent health</span>
              </li>
            ))}
          </ul>
        </Block>
      ) : null}
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Fact label="Sessions">{formatInteger(issue.sessions)}</Fact>
        <Fact label="Calls">{formatInteger(issue.calls)}</Fact>
        <Fact label="Tool time">{formatDuration(issue.toolMs)}</Fact>
        <Fact label="Tokens">
          <Tokens tokens={issue.tokens} measured={tokensMeasured} />
        </Fact>
      </dl>
      {reading ? <ErrorText reading={reading} /> : null}
      {after ? <AfterErrorList after={after} total={issue.calls} /> : null}
      {issue.kind === "error_group" && issue.error ? (
        <ErrorDetail
          noDetail={issue.error.noDetail}
          failedArgsBytes={
            typeof issue.metrics.failedArgsBytes === "number" ? issue.metrics.failedArgsBytes : null
          }
          workedArgsBytes={
            typeof issue.metrics.workedArgsBytes === "number" ? issue.metrics.workedArgsBytes : null
          }
          firstSeenAt={issue.firstSeenAt}
          lastSeenAt={issue.lastSeenAt}
        />
      ) : null}
      <Bursts
        bursts={issue.bursts}
        total={issue.kind === "error_burst" ? issue.occurrences : issue.bursts.length}
      />
      <Sessions
        projectId={projectId}
        examples={issue.examples}
        issueId={issue.id}
        days={days}
        now={now}
      />
    </>
  );
  // Shown only where the `agents` flag shows the agent: it renders nothing elsewhere.
  const ask = <AskAboutIssue text={askAboutIssueText(issue)} />;
  if (!short) {
    return (
      <div className="flex flex-col gap-5" data-issue-panel={issue.kind}>
        {details}
        {ask}
      </div>
    );
  }
  const importance = importanceParts(
    short.share,
    plural(issue.sessions, "session"),
    short.fixFirst ? "Fix first" : `${SEVERITY_LABELS[issue.severity]} severity`,
  );
  // A rule's own cause and fix come first: the finding then shows in "Details" only.
  const finding = issue.finding && !ruleNextStep(issue, fix) ? issue.finding : null;
  const top = finding ? findingTop(finding, wordCount(importance.join(" · "))) : null;
  return (
    <ShortPanel
      kind={issue.kind}
      problem={top ? top.problem : problemSummary(issue)}
      importance={<ImportanceText parts={importance} />}
      next={
        top && finding ? (
          <FindingNext projectId={projectId} finding={finding} top={top} />
        ) : (
          <IssueNextUp projectId={projectId} issue={issue} fix={fix} proof={proof} days={days} />
        )
      }
      after={ask}
    >
      {details}
    </ShortPanel>
  );
}

/** Whether the rules give the issue its own next step: its fix, or a cause the traces hold. */
function ruleNextStep(issue: IssueRow, fix: IssueFixLink | null): boolean {
  if (fix?.working) return true;
  if (issue.tier === "hypothesis") return false;
  return fix !== null || (issue.tier !== undefined && Boolean(issue.cause?.cause));
}

/** The words before the fold, the headings and the mark included: 60, less a margin for the fold's own markup. */
const PANEL_TOP_WORDS = 58;

/** "17 of 20 sessions with it, 2 of 20 without": the check's counts, short, for above the fold. */
const shortCounts = (counts: CheckCounts): string =>
  `${counts.withYes} of ${counts.withAnswered} sessions with it, ${counts.withoutYes} of ${counts.withoutAnswered} without`;

interface FindingTop {
  title: string;
  problem: string;
  cause: string;
  counts: string;
  fix: string | null;
}

/**
 * A proven finding above the fold, within the Panel's 60 words: the counts and the mark whole,
 * the model's problem, cause and fix cut to share what is left (whole in "Details").
 */
function findingTop(finding: ShownFinding, importanceWords: number): FindingTop {
  const title = finding.fix ? "Cause and fix" : "Cause";
  const counts = `(${shortCounts(finding.counts)})`;
  const fixed =
    wordCount("Problem Importance") +
    importanceWords +
    wordCount(title) +
    wordCount(counts) +
    findingMarkWords(finding) +
    (finding.fix ? 1 : 0); // "Fix:"
  const texts = [finding.problem, finding.cause, finding.fix?.what ?? ""];
  const [problem, cause, fix] = shareWords(
    texts.map(wordCount),
    Math.max(PANEL_TOP_WORDS - fixed, 3),
  );
  return {
    title,
    problem: clipWords(finding.problem, problem!),
    cause: clipWords(finding.cause, cause!),
    counts,
    fix: finding.fix ? clipWords(finding.fix.what, fix!) : null,
  };
}

/** Words for each text out of a budget: each its own count when they fit, else an even share. */
function shareWords(needs: readonly number[], budget: number): number[] {
  const out = needs.map(() => 0);
  let left = budget;
  const order = needs.map((need, index) => ({ need, index })).sort((a, b) => a.need - b.need);
  order.forEach(({ need, index }, rank) => {
    const share = Math.floor(left / (order.length - rank));
    out[index] = Math.min(need, Math.max(share, need > 0 ? 1 : 0));
    left -= out[index]!;
  });
  return out;
}

/** The finding as the next step: its cause with the check's counts, its fix, and who wrote them. */
function FindingNext({
  projectId,
  finding,
  top,
}: {
  projectId: string;
  finding: ShownFinding;
  top: FindingTop;
}) {
  return (
    <Block title={top.title}>
      <p className="text-sm text-fg" data-panel-next="finding">
        {top.cause} <span className="text-fg-muted tabular-nums">{top.counts}</span>
      </p>
      {top.fix ? (
        <p className="text-sm text-fg" data-finding-top-fix="">
          Fix: {top.fix}
        </p>
      ) : null}
      <FindingMark projectId={projectId} finding={finding} />
    </Block>
  );
}

/** "If fixed +2 pts", as the issue categories said it. */
const ifFixed = (points: number): string => `If fixed +${points} ${points === 1 ? "pt" : "pts"}`;

/** Where an issue stands in the one list: its share of the calls that go wrong, and whether it is among the few. */
export interface PanelImportance {
  /** Null when it counts no calls. */
  share: number | null;
  fixFirst: boolean;
  /** Health score points fixing it would win back (an Agent health issue, on Agent health). */
  points?: number;
}

/**
 * The Panel of the one list: three blocks always in view (the problem in one sentence, how
 * important it is in one line, the next step), and every block of the full Panel in one fold,
 * "Details", closed.
 */
function ShortPanel({
  kind,
  problem,
  importance,
  next,
  health = false,
  after = null,
  children,
}: {
  kind: string;
  problem: string;
  importance: ReactNode;
  next: ReactNode;
  health?: boolean;
  /** Under the fold, outside it: one more way on (asking the agent). */
  after?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className="flex flex-col gap-5"
      {...(health ? { "data-health-panel": kind } : { "data-issue-panel": kind })}
      data-panel-short=""
    >
      <div className="flex flex-col gap-5" data-panel-top="">
        <Block title="Problem">
          <p className="text-sm text-fg">{problem}</p>
        </Block>
        <Block title="Importance">{importance}</Block>
        {next}
      </div>
      <Disclosure title="Details">
        <div className="flex flex-col gap-5 pt-3" data-panel-details="">
          {children}
        </div>
      </Disclosure>
      {after}
    </div>
  );
}

/** The Importance line's three figures. */
function importanceParts(share: number | null, second: string, third: string | null): string[] {
  return [
    share === null ? "Not counted in calls" : `${formatPercent(share)} of the calls that go wrong`,
    second,
    ...(third ? [third] : []),
  ];
}

/** Three figures in one line: the share of the calls that go wrong, how widespread, and how urgent. */
function ImportanceLine({
  share,
  second,
  third,
}: {
  share: number | null;
  second: string;
  third: string | null;
}) {
  return <ImportanceText parts={importanceParts(share, second, third)} />;
}

function ImportanceText({ parts }: { parts: readonly string[] }) {
  return (
    <p className="text-sm text-fg tabular-nums" data-panel-importance="">
      {parts.join(" · ")}
    </p>
  );
}

/**
 * The one next step of a session issue: its fix; else its cause, when the traces hold one; else,
 * at the Hypothesis tier, a trace to look at; else its evidence to copy for a coding agent. A
 * Hypothesis never shows a cause or a fix here.
 */
function IssueNextUp({
  projectId,
  issue,
  fix,
  proof,
  days,
}: {
  projectId: string;
  issue: IssueRow;
  fix: IssueFixLink | null;
  proof: string | null;
  days: number;
}) {
  const tier = fix?.working ? "verified" : issue.tier;
  if (tier === "hypothesis") {
    const seeIt = (
      <SeeIt projectId={projectId} examples={issue.examples} issueId={issue.id} days={days} />
    );
    return (
      <Block title="To look at">
        <span data-panel-next="look">
          {issue.examples.length > 0 ? seeIt : <CopyForAgent issue={issue} proof={proof} />}
        </span>
      </Block>
    );
  }
  if (fix) {
    return (
      <Block title="Fix">
        <p className="text-sm text-fg" data-panel-next="fix">
          {fix.title}.
        </p>
        <Link
          href={fix.href}
          prefetch={false}
          className={`${buttonVariants({ variant: "secondary", size: "sm" })} self-start`}
          data-issue-fix={fix.fixId}
        >
          Open the fix
          <ArrowUpRight aria-hidden className="size-3.5" />
        </Link>
      </Block>
    );
  }
  const cause = tier ? (issue.cause?.cause ?? null) : null;
  if (cause) {
    return (
      <Block title="Cause known, no proven fix">
        <p className="text-sm text-fg" data-panel-next="cause">
          {causeSentence(issue, cause)}
        </p>
      </Block>
    );
  }
  return (
    <Block title="Next step">
      <span className="self-start" data-panel-next="copy">
        <CopyForAgent issue={issue} proof={proof} />
      </span>
    </Block>
  );
}

function CopyForAgent({ issue, proof }: { issue: IssueRow; proof: string | null }) {
  return (
    <CopyChangeButton
      text={investigatePrompt(issue, proof)}
      label="Copy for your coding agent"
      size="sm"
      variant="secondary"
    />
  );
}

/** A tool's calls on Traces, failed ones only when the issue is about failing. */
function toolCallsHref(projectId: string, toolId: string, errorsOnly: boolean): string {
  const search = new URLSearchParams({ tool: toolId, ...(errorsOnly ? { errorOnly: "1" } : {}) });
  return `/project/${projectId}/traces/spans?${search.toString()}`;
}

/**
 * What the Panel says about one of Agent health's own issues: its claim and
 * what it costs, as Agent health counts them, its fix, and where its evidence
 * is: the tool's calls on Traces, and the issue on Agent health.
 */
export function HealthPanelBody({
  projectId,
  issue,
  fix = null,
  short,
}: {
  projectId: string;
  issue: HealthIssueRow;
  fix?: IssueFixLink | null;
  /** The one list (`healthOneIssueList`): open on the problem, its importance and the next step; the rest in "Details". */
  short?: PanelImportance;
}) {
  const errorsOnly = issue.group === "errors";
  const details = (
    <>
      {issue.toolIds.length > 0 ? <Tools projectId={projectId} toolIds={issue.toolIds} /> : null}
      <Block title="What happened">
        <p className="text-sm text-fg">{issue.claim}</p>
        {issue.cost ? <p className="text-ui text-fg-muted">{issue.cost}</p> : null}
      </Block>
      <Block title="What to change">
        {fix ? (
          <Link
            href={fix.href}
            prefetch={false}
            className={`${buttonVariants({ variant: "secondary", size: "sm" })} self-start`}
            data-issue-fix={fix.fixId}
          >
            {fix.group === "descriptions"
              ? "Open the fix on Fixes: update description"
              : "Open the fix on Fixes"}
            <ArrowUpRight aria-hidden className="size-3.5" />
          </Link>
        ) : (
          <p className="text-ui text-fg-muted">No fix is open for it on Fixes.</p>
        )}
      </Block>
      <Block title="See it">
        <ul className="flex flex-col" data-health-links="">
          {issue.toolIds.map((toolId) => (
            <li
              key={toolId}
              className="flex items-baseline justify-between gap-3 border-b border-line py-1.5 text-ui first:pt-0"
            >
              <Link
                href={toolCallsHref(projectId, toolId, errorsOnly)}
                prefetch={false}
                className={`${LINK} min-w-0 truncate`}
              >
                {errorsOnly ? `Failed calls of ${toolId}` : `Calls of ${toolId}`}
              </Link>
              <span className="shrink-0 text-xs text-fg-subtle">Open in Traces</span>
            </li>
          ))}
          <li className="flex items-baseline justify-between gap-3 py-1.5 text-ui first:pt-0">
            <Link
              href={issue.href}
              prefetch={false}
              className={`${LINK} min-w-0 truncate`}
              data-health-href=""
            >
              The issue, with its evidence
            </Link>
            <span className="shrink-0 text-xs text-fg-subtle">Open in Agent health</span>
          </li>
        </ul>
      </Block>
    </>
  );
  if (!short) {
    return (
      <div className="flex flex-col gap-5" data-health-panel={issue.kind}>
        {details}
      </div>
    );
  }
  const firstTool = issue.toolIds[0];
  return (
    <ShortPanel
      kind={issue.kind}
      health
      problem={issue.claim}
      importance={
        <ImportanceLine
          share={short.share}
          second={plural(issue.times, "time")}
          third={
            [
              short.points !== undefined ? ifFixed(short.points) : null,
              short.fixFirst ? "Fix first" : null,
            ]
              .filter(Boolean)
              .join(" · ") || null
          }
        />
      }
      next={
        fix ? (
          <Block title="Fix">
            <p className="text-sm text-fg" data-panel-next="fix">
              {fix.title}.
            </p>
            <Link
              href={fix.href}
              prefetch={false}
              className={`${buttonVariants({ variant: "secondary", size: "sm" })} self-start`}
              data-issue-fix={fix.fixId}
            >
              Open the fix
              <ArrowUpRight aria-hidden className="size-3.5" />
            </Link>
          </Block>
        ) : (
          <Block title="To look at">
            <Link
              href={firstTool ? toolCallsHref(projectId, firstTool, errorsOnly) : issue.href}
              prefetch={false}
              className={`${buttonVariants({ variant: "primary", size: "sm" })} self-start`}
              data-panel-next="look"
            >
              {firstTool ? "See it in a trace" : "See its evidence"}
              <ArrowRight aria-hidden />
            </Link>
          </Block>
        )
      }
    >
      {details}
      {short.points !== undefined ? (
        <p className="text-ui text-fg-muted" data-panel-points={short.points}>
          {ifFixed(short.points)} to the Health score.
        </p>
      ) : null}
    </ShortPanel>
  );
}
