"use client";

import { Button } from "@ratel/design-system/button";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Disclosure } from "@ratel/design-system/disclosure";
import { Section } from "@ratel/design-system/section";
import { useCopyToClipboard } from "@ratel/design-system/use-copy-to-clipboard";
import Link from "next/link";
import type { ReactNode } from "react";
import type { RunPageModel } from "@/lib/views/harness/page-model";
import type { PlaybookItem } from "@/lib/views/harness/types";
import { CaseList } from "./CaseList";
import { LiveResult } from "./LiveResult";
import { ShipCandidate } from "./ShipCandidate";

/** The cases that got worse and show here. The closed part below the view has all. */
const WORSE_SHOWN = 3;

/**
 * What the run learned, the cases that it made worse, and the act of a person. After the ship, the
 * live result takes this place and the text is closed below it.
 */
export function WhatToShip({
  model,
  projectId,
  canShip,
  newRun,
}: {
  model: RunPageModel;
  projectId: string;
  canShip: boolean;
  newRun: ReactNode;
}) {
  const { prompt, playbook, gain, live } = model;
  const learned = prompt ?? playbook;
  if (!learned) return null;
  const { ship, summary } = learned;
  const text = (
    <>
      {summary ? <p className="text-ui text-fg-muted">{summary}</p> : null}
      {prompt ? <PromptDiff diff={prompt.diff} /> : null}
      {playbook ? <Lessons items={playbook.items} /> : null}
      <GotWorse cases={gain?.after.worse ?? []} />
    </>
  );
  const act = (note: ReactNode) => (
    <div className="flex flex-col gap-2">
      {note}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <ShipCandidate
          projectId={projectId}
          ship={ship}
          allowed={canShip}
          proven={gain?.kind === "better"}
          newRun={newRun}
        />
        <CopyText
          text={prompt ? prompt.text : (playbook?.markdown ?? "")}
          label={prompt ? "Copy the prompt" : "Copy as Markdown"}
        />
        {prompt && !prompt.inCatalog ? (
          <Link
            href={`/project/${projectId}/catalogs/prompts?new=1`}
            className="rounded-md text-ui text-fg-muted outline-none hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus"
          >
            Add a prompt to the Catalog
          </Link>
        ) : null}
      </div>
    </div>
  );
  if (live) {
    return (
      <Section
        title="On live traffic"
        description="Your own scorers, on the runs from the 7 days before and the 7 days after the ship."
      >
        <LiveResult live={live} />
        {act(null)}
        <Disclosure title={prompt ? "The prompt that you shipped" : "The lessons that you shipped"}>
          <div className="flex flex-col gap-3">{text}</div>
        </Disclosure>
      </Section>
    );
  }
  return (
    <Section title="What to ship" surface>
      <div className="flex min-w-0 flex-col gap-3 p-4" data-to-ship="">
        {text}
        {act(
          ship.changed ? null : (
            <p className="max-w-3xl text-xs text-fg-muted" data-must-read="">
              A person must read this text before it goes live. The score shows only what your eval
              checks: in the first test of Harness, a prompt learned to hide the agent's earlier
              mistakes from the customer, and the score did not show it.
            </p>
          ),
        )}
      </div>
    </Section>
  );
}

function PromptDiff({ diff }: Pick<NonNullable<RunPageModel["prompt"]>, "diff">) {
  return (
    <section
      aria-label="The changes of the prompt"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard.
      tabIndex={0}
      className="max-h-80 overflow-auto rounded-lg border border-line bg-app px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-focus"
      data-prompt-diff=""
    >
      {diff.map((row, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows are a fixed list.
          key={index}
          data-diff-row={row.type}
          className={
            row.type === "add"
              ? "bg-success-subtle text-fg"
              : row.type === "del"
                ? "bg-danger-subtle text-fg-muted line-through"
                : "text-fg-muted"
          }
        >
          <span aria-hidden className="mr-2 text-fg-subtle select-none">
            {row.type === "add" ? "+" : row.type === "del" ? "−" : " "}
          </span>
          {row.text || " "}
        </div>
      ))}
    </section>
  );
}

const LESSON_COLUMNS: readonly Column<PlaybookItem>[] = [
  {
    id: "lesson",
    header: "Lesson",
    cell: ({ text }) => <span className="block py-2 whitespace-normal text-fg">{text}</span>,
  },
];

function Lessons({ items }: { items: PlaybookItem[] }) {
  return (
    <div data-playbook="">
      <DataTable
        caption="Lessons of the playbook"
        columns={LESSON_COLUMNS}
        rows={items}
        rowKey={({ id }) => id}
      />
    </div>
  );
}

function GotWorse({ cases }: { cases: Parameters<typeof CaseList>[0]["cases"] }) {
  if (cases.length === 0) return null;
  const more = cases.length - WORSE_SHOWN;
  return (
    <div
      className="flex flex-col gap-1.5 rounded-lg border border-warning/40 bg-warning-subtle px-3 py-2.5"
      data-got-worse={cases.length}
    >
      <h3 className="text-ui font-semibold text-fg">
        Read this before you ship: {cases.length === 1 ? "1 case" : `${cases.length} cases`} got
        worse
      </h3>
      <CaseList cases={cases.slice(0, WORSE_SHOWN)} />
      {more > 0 ? (
        <p className="text-xs text-fg-muted">And {more} more, in All changed cases below.</p>
      ) : null}
    </div>
  );
}

function CopyText({ text, label }: { text: string; label: string }) {
  const { copyStatus, copyToClipboard } = useCopyToClipboard();
  return (
    <Button variant="secondary" onClick={() => void copyToClipboard(text)}>
      {copyStatus === "copied" ? "Copied" : copyStatus === "failed" ? "Copy failed" : label}
    </Button>
  );
}
