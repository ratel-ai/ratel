"use client";

import { useState } from "react";
import { SectionPreview, WorkflowPreviewRows } from "@/components/console/health/SectionPreview";
import { SetupGuidePanel } from "@/components/console/health/SetupGuidePanel";
import { runSourcePill } from "@/components/console/health/setup-card-model";
import type { SetupStack } from "@/components/console/health/setup-guides";
import { toolSpansCopy } from "@/lib/views/health/tool-spans-copy";

/**
 * OpenTelemetry model calls arrive, but no tool span ever does, so no run can
 * be built and the page would wait forever. Says so, shows the tool span guide
 * in place, and an example of the workflows the spans would unlock. With `runSpans`, a run span
 * is enough and the guide is the run span's.
 */
export function ToolSpansMissing({ runSpans = false }: { runSpans?: boolean }) {
  const copy = toolSpansCopy(runSpans);
  const [stack, setStack] = useState<SetupStack | null>(null);
  return (
    <section
      data-health-state="tool_spans_missing"
      aria-labelledby="tool-spans-missing-title"
      className="card-enter rounded-2xl border border-forest-300 bg-forest-600/40 p-4 sm:p-5"
    >
      <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-accent-mark">
        Model calls only
      </div>
      <h2
        id="tool-spans-missing-title"
        className="mt-1.5 font-display text-lg font-semibold text-cream"
      >
        {copy.title}
      </h2>
      <p className="mt-1 max-w-2xl text-sm leading-6 text-warm-muted">{copy.body}</p>
      <div className="mt-3">
        <SetupGuidePanel pill={runSourcePill(runSpans)} stack={stack} onStack={setStack} />
      </div>
      {runSpans ? null : (
        <SectionPreview reason="no_tool_calls" lane="otel" showAction={false}>
          <WorkflowPreviewRows />
        </SectionPreview>
      )}
    </section>
  );
}
