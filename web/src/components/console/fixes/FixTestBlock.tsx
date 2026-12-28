"use client";

import { StatusDot } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { testPromptEditAction } from "@/app/(console)/project/[projectId]/improvement/fixes/prompt-edit-actions";
import type { CaseRef, Gate } from "@/lib/views/fix-tests/domain/result";
import type { FixTestView } from "@/lib/views/fix-tests/facts";

/**
 * A prompt edit's sandbox test on its panel (RTL-2304, `fixRequests`): how it was tested (the eval,
 * the cases, baseline against candidate, the versions each side read), each gate, the cases that
 * changed with their trials, and the next action. These are test results on the eval's cases; the
 * live metrics after a release stay in their own blocks (Shipped, Measured). The test never
 * publishes or approves: the reviewer decides on the request above.
 */

const STATE_WORDS: Record<FixTestView["state"], string> = {
  none: "Not tested",
  running: "Running",
  refused: "Not started",
  done: "Done",
};

const LINK =
  "inline-flex shrink-0 items-center gap-1 rounded-md text-xs text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus";

export function FixTestBlock({
  projectId,
  fixId,
  test,
}: {
  projectId: string;
  fixId: string;
  /** Null: the fix has no test yet. */
  test: FixTestView | null;
}) {
  const id = useId();
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const state = test?.state ?? "none";
  const canStart = state !== "running" && !(state === "done" && test?.passed);

  const start = () =>
    startTransition(async () => {
      setError(null);
      const result = await testPromptEditAction({ projectId, fixId });
      if (!result.ok) setError(result.error);
      router.refresh();
    });

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3" data-fix-test={state}>
      <div className="flex items-center gap-2">
        <h3 id={id} className="text-ui font-semibold text-fg">
          Test before review
        </h3>
        <span className="rounded-full bg-fg/6 px-2 py-0.5 text-xs text-fg-muted">
          {state === "done" ? (test?.passed ? "Passed" : "Not passed") : STATE_WORDS[state]}
        </span>
      </div>
      <p className="text-xs text-fg-subtle">
        Results of a sandbox eval on its cases, not live metrics. Live results show under Shipped
        after a release.
      </p>
      {test?.method ? (
        <p className="text-ui text-fg-muted" data-fix-test-method>
          {test.method.text}
        </p>
      ) : null}
      {test && test.gates.length > 0 ? <Gates gates={test.gates} /> : null}
      {test?.state === "done" ? <ChangedCases test={test} /> : null}
      <p className="text-sm text-fg" data-fix-test-next>
        <span className="text-fg-muted">Next: </span>
        {test?.nextAction ??
          "The test starts when Ratel finds a sandbox eval that reads the prompt."}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {canStart ? (
          <Button
            size="sm"
            variant="secondary"
            className="rounded-full"
            loading={busy}
            onClick={start}
            data-action="test-fix"
          >
            {state === "none" ? "Test now" : "Test again"}
          </Button>
        ) : null}
        {test?.links.comparison ? (
          <Link href={test.links.comparison} className={LINK}>
            Compare the two runs
            <ArrowUpRight aria-hidden className="size-3" />
          </Link>
        ) : null}
      </div>
      {error ? <p className="text-ui text-danger">{error}</p> : null}
    </section>
  );
}

function Gates({ gates }: { gates: readonly Gate[] }) {
  return (
    <ul className="flex flex-col gap-1.5 rounded-lg border border-line px-3 py-2">
      {gates.map((gate) => (
        <li key={gate.code} data-fix-test-gate={gate.code} data-ok={gate.ok ? "" : undefined}>
          <StatusDot
            tone={gate.ok ? "success" : "danger"}
            label={gate.text}
            className={gate.ok ? "text-fg-muted" : "text-fg"}
          />
        </li>
      ))}
    </ul>
  );
}

function ChangedCases({ test }: { test: FixTestView }) {
  const { fixed, regressed, unchanged, inconclusive } = test.changed;
  return (
    <div className="flex flex-col gap-2" data-fix-test-cases>
      <CaseList title="Regressed" rows={regressed} links={test.trialLinks} tone="danger" />
      <CaseList title="Fixed" rows={fixed} links={test.trialLinks} tone="success" />
      <p className="text-xs text-fg-subtle">
        {test.coverage.compared} of {test.coverage.required} required cases compared · {unchanged}{" "}
        unchanged · {inconclusive} inconclusive
      </p>
    </div>
  );
}

function CaseList({
  title,
  rows,
  links,
  tone,
}: {
  title: string;
  rows: readonly CaseRef[];
  links: Readonly<Record<string, string>>;
  tone: "success" | "danger";
}) {
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs font-semibold text-fg-muted">
        {title} ({rows.length})
      </p>
      <ul className="flex flex-col gap-1">
        {rows.map((row) => (
          <li key={row.caseId} className="flex items-center gap-2">
            <StatusDot tone={tone} label={row.name} className="text-ui text-fg" />
            {links[row.caseId] ? (
              <Link href={links[row.caseId] ?? "#"} className={LINK}>
                Trial
                <ArrowUpRight aria-hidden className="size-3" />
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
