import { StatusDot } from "@ratel/design-system/badge";
import type { PartAdviceView } from "@/lib/views/harness/page-model";

/** Whether a new run of one part is worth its cost, and why. */
export function PartAdvice({ advice }: { advice: PartAdviceView }) {
  return (
    <>
      <StatusDot tone={advice.tone} label={advice.label} />
      <span className="text-fg-muted">{advice.reason}</span>
    </>
  );
}
