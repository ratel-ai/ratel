"use client";

import { cn } from "@ratel/design-system/cn";
import { IntentPin, TaskPin, ToolPin } from "@ratel/design-system/entity";
import type { MouseEvent, ReactNode } from "react";
import { type RowPin, rowSubject } from "@/lib/views/fixes/review";
import type { FixSubject } from "@/lib/views/fixes/types";

/**
 * What a fix touches, as pins (DESIGN.md, The product's nouns): a tool in
 * mono with its wrench, a task with its color, an intent with its speech
 * mark. In the table a pin filters the list in place; in the Panel it opens
 * the tool on Catalog, the task's page or the intent on Intents.
 *
 * PRIVACY: names are text inside the pins, never attributes; an intent is
 * named from people's asks.
 */

type Param = RowPin["param"];

const WORD: Readonly<Record<Param, string>> = { tool: "tool", task: "task", topic: "intent" };

const PIN_TEXT =
  "h-5 border-transparent bg-transparent px-0 text-xs text-fg-subtle group-hover/pin:text-fg group-hover/pin:underline";

/** A row's pin: a task with its color square and its chain of steps, a tool in mono, an intent in plain words. */
function rowPin(pin: RowPin, className: string): ReactNode {
  if (pin.param === "task")
    return <TaskPin name={pin.label} slot={pin.color ?? null} className={className} />;
  if (pin.param === "tool") return <ToolPin name={pin.label} className={className} />;
  return (
    <span className={cn("inline-flex min-w-0 items-center", className)}>
      <span className="min-w-0 truncate">{pin.label}</span>
    </span>
  );
}

/**
 * What a row touches, quiet under its title, on one line (`rowSubject`): the
 * tools the title leaves out, else the task and the intent, then "+N". Each
 * name truncates. A click filters the list to that tool, task or intent.
 */
export function AffectsPins({
  subject,
  title,
  hrefFor,
  onFilter,
}: {
  subject: FixSubject;
  /** The row's title: a tool it names is not pinned again. */
  title: string;
  hrefFor: (param: Param, value: string) => string;
  onFilter: (param: Param, value: string) => void;
}) {
  const { pins, more } = rowSubject(subject, title);
  if (pins.length === 0) {
    // The title names the fix's only tools: nothing more to say.
    return subject.tools.length > 0 ? null : (
      <span className="text-xs text-fg-faint">Whole project</span>
    );
  }
  return (
    <span className="flex h-5 min-w-0 items-center gap-3" data-fix-pins="">
      {pins.map((pin) => (
        <a
          key={`${pin.param}:${pin.id}`}
          href={hrefFor(pin.param, pin.id)}
          onClick={(event: MouseEvent<HTMLAnchorElement>) => {
            if (
              event.defaultPrevented ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            onFilter(pin.param, pin.id);
          }}
          className="group/pin inline-flex max-w-full min-w-0 shrink rounded-md outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <span className="sr-only">Show fixes for the {WORD[pin.param]} </span>
          {rowPin(pin, cn("max-w-full shrink", PIN_TEXT))}
        </a>
      ))}
      {more > 0 ? (
        <span className="shrink-0 text-xs text-fg-subtle tabular-nums">
          +{more}
          <span className="sr-only"> more</span>
        </span>
      ) : null}
    </span>
  );
}

/** The Panel's pins: every tool, task and intent the fix touches, each opening where it lives. */
export function AffectsLinks({ subject }: { subject: FixSubject }) {
  const pins = [
    ...subject.tools.map((tool) => (
      <ToolPin key={`tool:${tool.id}`} name={tool.label} href={tool.href} className="max-w-64" />
    )),
    ...subject.tasks.map((task) => (
      <TaskPin
        key={`task:${task.id}`}
        name={task.label}
        slot={task.color}
        href={task.href}
        className="max-w-64"
      />
    )),
    ...subject.topics.map((topic) => (
      <IntentPin
        key={`topic:${topic.id}`}
        name={topic.label}
        href={topic.href}
        className="max-w-64"
      />
    )),
  ];
  if (pins.length === 0)
    return <p className="text-ui text-fg-muted">The whole project, not one tool or task.</p>;
  return <div className="flex flex-wrap gap-1.5">{pins}</div>;
}
