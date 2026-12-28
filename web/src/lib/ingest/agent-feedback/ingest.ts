import type { AttrMap, DecodedSpan } from "@/lib/ingest/otlp/types";
import { feedbackAttributes } from "./capture";
import { agentFeedbackEnabled } from "./gate";

const NONE: ReadonlyMap<string, AttrMap> = new Map();

/** What ingest keeps of a batch's feedback calls. A batch with none never reads the switch. */
export async function agentFeedbackCapture(
  projectId: string,
  spans: readonly DecodedSpan[],
  enabled: (projectId: string) => Promise<boolean> = agentFeedbackEnabled,
): Promise<ReadonlyMap<string, AttrMap>> {
  const found = feedbackAttributes(spans);
  return found.size > 0 && (await enabled(projectId)) ? found : NONE;
}
