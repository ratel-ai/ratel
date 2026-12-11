"use client";

import { cn } from "@ratel/design-system/cn";
import { Popover, PopoverContent, PopoverTrigger } from "@ratel/design-system/popover";
import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { STEP_GUIDANCE } from "@/lib/console/onboarding/flow/guidance";
import { PHASE_TITLE, phaseGroups } from "@/lib/console/onboarding/flow/phases";
import { flowStepHref, type WalkItem, type WalkState } from "@/lib/console/onboarding/flow/walk";
import { OnboardingStepper } from "./OnboardingStepper";

/** The compact ways to show where the person is in the flow, instead of the list beside it. */
export type ProgressStyle = "bar" | "phases" | "menu";

const SEGMENT: Readonly<Record<WalkState, string>> = {
  done: "bg-success",
  running: "bg-info",
  skipped: "bg-line-strong",
  next: "bg-line-strong",
  todo: "bg-line",
};

/** One thin segment per step; the shown one is lit. Each is a link to its step. */
function Segments({ projectId, items }: { projectId?: string; items: readonly WalkItem[] }) {
  return (
    <ol className="flex gap-1">
      {items.map((item) => {
        const bar = (
          <span
            aria-hidden
            className={cn(
              "block h-1 rounded-full transition-colors duration-160",
              item.selected ? "bg-fg" : SEGMENT[item.state],
            )}
          />
        );
        const title = STEP_GUIDANCE[item.id].title;
        return (
          <li
            key={item.id}
            className="min-w-0 flex-1"
            aria-current={item.selected ? "step" : undefined}
          >
            {projectId ? (
              <Link
                href={flowStepHref(projectId, item.id)}
                title={title}
                aria-label={title}
                className="block py-2 outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                {bar}
              </Link>
            ) : (
              <span title={title} className="block py-2">
                {bar}
                <span className="sr-only">{title}</span>
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function FlowProgress({
  style,
  projectId,
  items,
}: {
  style: ProgressStyle;
  projectId?: string;
  items: readonly WalkItem[];
}) {
  const index = items.findIndex((item) => item.selected);
  const count = `${index + 1} of ${items.length}`;
  if (style === "bar") {
    return (
      <nav aria-label="Setup steps" className="space-y-1">
        <Segments projectId={projectId} items={items} />
        <p className="text-xs text-fg-subtle tabular-nums">Step {count}</p>
      </nav>
    );
  }
  if (style === "phases") {
    const groups = phaseGroups(items);
    return (
      <nav
        aria-label="Setup steps"
        className="grid gap-3"
        style={{ gridTemplateColumns: groups.map((group) => `${group.items.length}fr`).join(" ") }}
      >
        {groups.map((group) => (
          <div key={group.phase} className="min-w-0">
            <p
              className={cn(
                "flex items-baseline justify-between gap-2 text-xs",
                group.current ? "font-medium text-fg" : "text-fg-subtle",
              )}
            >
              <span className="truncate">{PHASE_TITLE[group.phase]}</span>
              <span className="tabular-nums text-fg-faint">
                {group.settled}/{group.items.length}
              </span>
            </p>
            <Segments projectId={projectId} items={group.items} />
          </div>
        ))}
      </nav>
    );
  }
  const settled = items.filter((item) => item.state === "done" || item.state === "skipped").length;
  return (
    <nav aria-label="Setup steps" className="space-y-1">
      <div className="h-1 overflow-hidden rounded-full bg-line">
        <div
          className="h-full rounded-full bg-success transition-[width] duration-300"
          style={{ width: `${(settled / Math.max(items.length, 1)) * 100}%` }}
        />
      </div>
      <Popover>
        <PopoverTrigger className="-mx-1 inline-flex items-center gap-1 rounded-md px-1 py-1 text-xs text-fg-subtle tabular-nums outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus">
          Step {count}
          <ChevronDown aria-hidden className="size-3.5" />
        </PopoverTrigger>
        <PopoverContent className="w-64 p-2">
          <OnboardingStepper projectId={projectId} items={items} label="Setup steps" />
        </PopoverContent>
      </Popover>
    </nav>
  );
}
