"use client";

import { IntentPin, TaskPin, ToolPin } from "@ratel/design-system/entity";
import type { FixSubject } from "@/lib/views/fixes/types";

/**
 * What a fix touches, as pins (DESIGN.md, The product's nouns): a tool in
 * mono with its wrench, a task with its color, an intent with its speech
 * mark. In the Panel a pin opens the tool on Catalog, the task's page or the
 * intent on Intents.
 *
 * PRIVACY: names are text inside the pins, never attributes; an intent is
 * named from people's asks.
 */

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
