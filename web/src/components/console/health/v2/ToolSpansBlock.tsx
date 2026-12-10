"use client";

import { Wrench } from "lucide-react";
import { runSourcePill } from "@/components/console/health/setup-card-model";
import { Guide } from "@/components/console/health/v2/SetupGuidePanel";
import { toolSpansCopy } from "@/lib/views/health/page-state-copy";

/**
 * Model calls arrive over OpenTelemetry, but no tool span ever does (and, with `runSpans`, no run
 * span either), so no run can be built and the page would wait forever. Says so, with the guide of
 * the span to send in place.
 */
export function ToolSpansBlock({ runSpans = false }: { runSpans?: boolean }) {
  const copy = toolSpansCopy(runSpans);
  return (
    <section
      aria-labelledby="tool-spans-title"
      data-health-state="tool_spans_missing"
      className="flex flex-col gap-4 rounded-lg border border-line bg-raised p-5"
    >
      <div className="flex items-start gap-3">
        <Wrench aria-hidden strokeWidth={1.5} className="mt-0.5 size-5 shrink-0 text-fg-subtle" />
        <div className="flex flex-col gap-1">
          <h2 id="tool-spans-title" className="text-sm font-semibold text-fg">
            {copy.title}
          </h2>
          <p className="max-w-2xl text-sm text-fg-muted">{copy.body}</p>
        </div>
      </div>
      <Guide pill={runSourcePill(runSpans)} />
    </section>
  );
}
