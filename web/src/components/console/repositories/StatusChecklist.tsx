"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Check, CircleAlert, CircleDashed, CircleHelp, ExternalLink, X } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type {
  ChecklistAction,
  ChecklistLine,
  ChecklistState,
} from "@/lib/console/repositories/status-checklist";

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
 * The status checklist of one linked repository: one line per part of the integration, with its
 * count, and for a line that does not work, its one action (a link, or `Find agents`).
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
            className="flex items-start gap-3 px-4 py-3 [&_svg]:size-4 [&_svg]:shrink-0"
          >
            <span className="mt-0.5" title={STATE_WORDS[line.state]}>
              {STATE_ICON[line.state]}
              <span className="sr-only">{STATE_WORDS[line.state]}:</span>
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-ui font-medium text-fg">{line.label}</span>
              <span className="text-ui text-fg-muted [overflow-wrap:anywhere]">{line.detail}</span>
            </span>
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

function LineAction({
  action,
  onFindAgents,
  findDisabled,
}: {
  action: ChecklistAction;
  onFindAgents: () => void;
  findDisabled: boolean;
}) {
  const style = cn(buttonVariants({ size: "sm" }), "shrink-0");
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
