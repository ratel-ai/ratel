"use client";

import { StatusDot } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Disclosure } from "@ratel/design-system/disclosure";
import { Section } from "@ratel/design-system/section";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { AnswerProof, CaseProof, RunProof, TextView } from "@/lib/views/harness/proof";
import { PROOF_ID } from "./ResultCard";

/** The better cases that show first. The ones that got worse always all show. */
const BETTER_SHOWN = 3;
/** A longer text is cut until a person asks for all of it. */
const LONG_CHARS = 320;

const TONES = { pass: "success", fail: "danger", invalid: "neutral" } as const;

/** The test cases with both answers, so that a person can check the result with their own eyes. */
export function Proof({ proof }: { proof: RunProof }) {
  const { cases, counts } = proof;
  const [showsAll, setShowsAll] = useState(false);
  const [othersOpen, setOthersOpen] = useState(false);
  const of = (...changes: CaseProof["change"][]) =>
    cases.filter(({ change }) => changes.includes(change));
  const better = of("better");
  const worse = of("worse");
  const others = of("same", "unscored");
  const hidden = showsAll ? 0 : Math.max(0, better.length - BETTER_SHOWN);
  return (
    <div id={PROOF_ID} className="scroll-mt-20" data-proof="">
      <Section
        title="Proof"
        description={`${countOf(cases.length, "test case")}: ${counts.better} better, ${counts.worse} worse, ${counts.same} with the same result${counts.unscored > 0 ? `, ${counts.unscored} not scored` : ""}.`}
      >
        {better.length > 0 ? (
          <Cases
            title={`Better (${better.length})`}
            cases={better.slice(0, better.length - hidden)}
          />
        ) : null}
        {hidden > 0 ? (
          <Button
            variant="secondary"
            size="sm"
            className="self-start"
            onClick={() => setShowsAll(true)}
          >
            Show {hidden} more better {hidden === 1 ? "case" : "cases"}
          </Button>
        ) : null}
        {worse.length > 0 ? <Cases title={`Worse (${worse.length})`} cases={worse} /> : null}
        {others.length > 0 ? (
          <Disclosure
            title={`All other cases (${others.length})`}
            hint="No change in the result"
            open={othersOpen}
            onOpenChange={setOthersOpen}
          >
            {/* Both answers of each case are much text, so they are drawn when a person asks. */}
            {othersOpen ? <CaseCards cases={others} /> : null}
          </Disclosure>
        ) : null}
      </Section>
    </div>
  );
}

function Cases({ title, cases }: { title: string; cases: readonly CaseProof[] }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-ui font-medium text-fg">{title}</h3>
      <CaseCards cases={cases} />
    </div>
  );
}

function CaseCards({ cases }: { cases: readonly CaseProof[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {cases.map((one) => (
        <CaseCard key={one.id} one={one} />
      ))}
    </ul>
  );
}

function CaseCard({ one }: { one: CaseProof }) {
  const { change, question, before, after, href } = one;
  const [isWhole, setIsWhole] = useState(false);
  const isLong = [question, before.answer, after.answer].some(
    ({ text }) => text && (text.length > LONG_CHARS || text.split("\n").length > 6),
  );
  return (
    <li
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-raised p-4 shadow-card"
      data-case={change}
    >
      <div className="flex min-w-0 items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs text-fg-subtle">Question</p>
          <Captured view={question} isWhole={isWhole} className="text-sm font-medium" />
        </div>
        <Link
          href={href}
          className="inline-flex shrink-0 items-center gap-1 rounded-md text-xs text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
        >
          Open the task
          <ArrowUpRight aria-hidden className="size-3" />
        </Link>
      </div>
      <div className="grid gap-x-6 gap-y-4 border-t border-line pt-3 md:grid-cols-2">
        <Answer title="Before" answer={before} isWhole={isWhole} />
        <Answer title="After" answer={after} isWhole={isWhole} />
      </div>
      {isLong ? (
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          aria-expanded={isWhole}
          onClick={() => setIsWhole(!isWhole)}
        >
          {isWhole ? "Show less" : "Show the full answers"}
        </Button>
      ) : null}
    </li>
  );
}

function Answer({
  title,
  answer: { answer, result, verdict, reasons },
  isWhole,
}: {
  title: string;
  answer: AnswerProof;
  isWhole: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-answer={title.toLowerCase()}>
      <p className="flex items-center gap-3 text-xs text-fg-subtle">
        {title}
        <StatusDot tone={TONES[result]} label={verdict} />
      </p>
      <Captured view={answer} isWhole={isWhole} className="text-ui" />
      <ul className="flex flex-col gap-0.5 text-xs text-fg-muted">
        {reasons.map((reason) => (
          <li key={reason} className="wrap-anywhere">
            {reason}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Captured({
  view: { text, missing },
  isWhole,
  className,
}: {
  view: TextView;
  isWhole: boolean;
  className: string;
}) {
  if (text === null) return <p className="text-ui text-fg-subtle italic">{missing}</p>;
  return (
    <p
      className={cn(
        "whitespace-pre-wrap text-fg wrap-anywhere",
        className,
        !isWhole && "line-clamp-6",
      )}
    >
      {text}
    </p>
  );
}

function countOf(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
