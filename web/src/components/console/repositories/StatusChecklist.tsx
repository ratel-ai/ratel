"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Tooltip } from "@ratel/design-system/tooltip";
import { Check, CircleAlert, CircleDashed, CircleHelp, ExternalLink, X } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import type {
  ChecklistAction,
  ChecklistLine,
  ChecklistState,
} from "@/lib/console/repositories/status-checklist";
import { CommitPromptDialog } from "./CommitPromptDialog";

const STATE_ICON: Record<ChecklistState, ReactNode> = {
  ok: <Check aria-hidden className="text-success" />,
  partial: <CircleAlert aria-hidden className="text-warning" />,
  missing: <X aria-hidden className="text-danger" />,
  waiting: <CircleDashed aria-hidden className="text-fg-faint" />,
  unknown: <CircleHelp aria-hidden className="text-fg-faint" />,
};

/** What a screen reader says for each mark. */
const STATE_WORDS: Record<ChecklistState, string> = {
  ok: "Works",
  partial: "Partly works",
  missing: "Missing",
  waiting: "Waiting",
  unknown: "Not known",
};

/**
 * The status checklist of one linked repository: one line per part of the integration. A line that
 * works is its mark, its label and at most a tiny fact; a line that does not is one short sentence
 * and its one action (a link, `Find agents`, or `Fix`, which opens the commit prompt). The longer
 * explanation of a line is its tooltip.
 */
export function StatusChecklist({
  lines,
  onFindAgents,
  findDisabled,
}: {
  lines: readonly ChecklistLine[];
  onFindAgents: () => void;
  findDisabled: boolean;
}) {
  return (
    <section aria-labelledby="repository-status" className="flex flex-col gap-2">
      <h4 id="repository-status" className="text-ui font-medium text-fg">
        Status
      </h4>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {lines.map((line) => (
          <li
            key={line.id}
            data-state={line.state}
            className="flex min-h-10 items-center gap-3 px-4 py-2 [&_svg]:size-4 [&_svg]:shrink-0"
          >
            <span title={STATE_WORDS[line.state]}>
              {STATE_ICON[line.state]}
              <span className="sr-only">{STATE_WORDS[line.state]}:</span>
            </span>
            <LineText line={line} />
            {line.action ? (
              <LineAction
                action={line.action}
                onFindAgents={onFindAgents}
                findDisabled={findDisabled}
              />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "GitHub connected · acme", or "Traces with a commit  26% have a commit (from time)." */
function LineText({ line }: { line: ChecklistLine }) {
  const text = (
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-ui">
      <span className="font-medium text-fg">{line.label}</span>
      {line.fact ? (
        <span className="text-fg-muted">
          <span aria-hidden>· </span>
          {line.fact}
        </span>
      ) : null}
      {line.detail ? (
        <span className="text-fg-muted [overflow-wrap:anywhere]">{line.detail}</span>
      ) : null}
      {line.hint ? <span className="sr-only">{line.hint}</span> : null}
    </span>
  );
  if (!line.hint) return text;
  return (
    <Tooltip
      content={<span className="block max-w-96 whitespace-normal">{line.hint}</span>}
      side="bottom"
    >
      {text}
    </Tooltip>
  );
}

function LineAction({
  action,
  onFindAgents,
  findDisabled,
}: {
  action: ChecklistAction;
  onFindAgents: () => void;
  findDisabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const style = cn(buttonVariants({ size: "sm" }), "shrink-0");
  if ("prompt" in action) {
    return (
      <>
        <button type="button" className={style} onClick={() => setOpen(true)}>
          {action.label}
        </button>
        <CommitPromptDialog
          open={open}
          onOpenChange={setOpen}
          prompt={action.prompt}
          docs={action.docs}
        />
      </>
    );
  }
  if ("run" in action) {
    return (
      <button type="button" className={style} disabled={findDisabled} onClick={onFindAgents}>
        {action.label}
      </button>
    );
  }
  if (!/^https?:\/\//.test(action.href)) {
    return (
      <Link href={action.href} className={style}>
        {action.label}
      </Link>
    );
  }
  return (
    <a href={action.href} target="_blank" rel="noreferrer" className={style}>
      {action.label}
      <ExternalLink aria-hidden />
    </a>
  );
}
