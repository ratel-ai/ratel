/**
 * The evidence that a card reads from the project (aliased by scripts/build.mts): a view has no
 * reader of it, so none of it is ever drawn there. The card says what it holds itself.
 */
import { Hero } from "@/components/console/agent/evidence/deck/frame";

export const EvidenceBody = () => null;
export const EvidencePreview = () => null;
export const ReadBody = () => null;

/** The card holds these figures itself: a view says them, and leaves out the chart under them. */
export const LiveRuns: typeof import("@/components/console/agent/evidence/deck/bodies").LiveRuns =
  ({ label, total, state }) => (
    <Hero figure={total} what={label} detail={`In the last 7 days. ${state}`} />
  );
