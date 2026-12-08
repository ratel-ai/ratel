import type { ContentKind } from "@/lib/readings/trace-signals/project-profile";
import { PROFILE_TEXT_SHARE } from "@/lib/readings/trace-signals/project-profile";
import type { SetupKey, StoredSetup } from "@/lib/readings/trace-signals/setup-facts";

/**
 * What content the traces hold, read from the step types they show (RAT-1920), with no project
 * kind. Pure, from the setup facts a signal run stores:
 *
 * - Model calls (or SDK turns): the share that carried the person's words. All of them is `text`;
 *   some is `partial`; none is `structure_only`: capture looks off, worth saying.
 * - No model call and no SDK turn, only tool calls or other steps: `none_by_design`. There is no
 *   message to capture, so nothing is asked for.
 * - Nothing read: null, and the pages read as before.
 */
export function contentSeen(setup: StoredSetup | null): ContentKind | null {
  if (!setup) return null;
  const share = (key: SetupKey): number | null =>
    setup.facts.find((fact) => fact.key === key)?.share ?? null;
  const modelCalls = (share("otel_model_calls") ?? 0) > 0;
  if (modelCalls || setup.lanes.sdk) {
    const text = Math.max(
      modelCalls ? (share("otel_content") ?? 0) : 0,
      setup.lanes.sdk ? (share("sdk_user_messages") ?? 0) : 0,
    );
    if (text >= PROFILE_TEXT_SHARE) return "text";
    return text > 0 ? "partial" : "structure_only";
  }
  return setup.lanes.otel ? "none_by_design" : null;
}
