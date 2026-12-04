import { IntentsSkeleton } from "@/components/console/intents/IntentsSkeleton";
import { INTENTS_TITLE, IntentsLegend } from "@/components/console/intents/TopicsView";

/** All intents while it loads: the header's legend is already there, only its numbers come with the page. */
export default function IntentsLoading() {
  return <IntentsSkeleton title={INTENTS_TITLE} description={<IntentsLegend />} />;
}
