"use client";

import { cn } from "@ratel/design-system/cn";
import { Section } from "@ratel/design-system/section";
import { SegmentedControl } from "@ratel/design-system/tabs";
import { type ReactNode, useState } from "react";
import type { RunPageModel } from "@/lib/views/harness/page-model";
import type { PlaybookItem } from "@/lib/views/harness/types";
import { CopyText } from "./CopyText";
import { TEXT_ID } from "./ResultCard";

type View = "new" | "old" | "changes";
const VIEWS = [
  { value: "new", label: "New" },
  { value: "old", label: "Old" },
  { value: "changes", label: "Changes" },
] as const satisfies ReadonlyArray<{ value: View; label: string }>;

/** The full text of the part. With an old one to compare with, a switch shows it and the changes. */
export function TrainedText({ prompt, playbook }: Pick<RunPageModel, "prompt" | "playbook">) {
  const [view, setView] = useState<View>("new");
  const trained = prompt ?? playbook;
  if (!trained) return null;
  const hasOld = prompt ? prompt.old !== "" : playbook?.old !== null;
  return (
    <div id={TEXT_ID} className="scroll-mt-20" data-trained-text="">
      <Section
        title={prompt ? "The new system prompt" : "The new playbook"}
        actions={
          <>
            {hasOld ? (
              <SegmentedControl
                label="What the text shows"
                options={VIEWS}
                value={view}
                onValueChange={setView}
              />
            ) : null}
            <CopyText
              text={prompt ? prompt.text : (playbook?.markdown ?? "")}
              label={prompt ? "Copy prompt" : "Copy playbook"}
            />
          </>
        }
      >
        <Scroll
          label={VIEWS.find(({ value }) => value === view)?.label ?? ""}
          mono={prompt !== null || view === "changes"}
        >
          {view === "changes" ? (
            <Diff diff={trained.diff} />
          ) : prompt ? (
            view === "old" ? (
              prompt.old
            ) : (
              prompt.text
            )
          ) : (
            <Lessons items={(view === "old" ? playbook?.old?.items : playbook?.items) ?? []} />
          )}
        </Scroll>
      </Section>
    </div>
  );
}

function Scroll({ label, mono, children }: { label: string; mono: boolean; children: ReactNode }) {
  return (
    <section
      aria-label={`${label} text`}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard.
      tabIndex={0}
      className={cn(
        "max-h-[32rem] overflow-y-auto rounded-lg border border-line bg-raised px-4 py-3 outline-none wrap-anywhere focus-visible:ring-2 focus-visible:ring-focus",
        mono ? "font-mono text-xs leading-5 whitespace-pre-wrap text-fg" : "text-ui text-fg",
      )}
    >
      {children}
    </section>
  );
}

const MARKS = { add: "+", del: "−", same: " " } as const;

function Diff({ diff }: { diff: NonNullable<RunPageModel["prompt"]>["diff"] }) {
  return diff.map((row, index) => (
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
        {MARKS[row.type]}
      </span>
      {row.text || " "}
    </div>
  ));
}

function Lessons({ items }: { items: readonly PlaybookItem[] }) {
  return (
    <ol className="flex list-decimal flex-col gap-2 pl-5" data-playbook="">
      {items.map(({ id, text }) => (
        <li key={id} className="pl-1">
          {text}
        </li>
      ))}
    </ol>
  );
}
