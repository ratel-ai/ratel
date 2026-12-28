import { TabNavSkeleton } from "@ratel/design-system/tabs";
import {
  QUALITY_SOURCES,
  type QualityTab,
  qualityTabLabel,
  visibleTabs,
} from "@/lib/views/quality/model";

const TABS = visibleTabs(QUALITY_SOURCES);

/**
 * Quality's tabs while the counts load: the real labels, the page's own tab selected. Each page
 * knows its tab, so nothing waits on the address.
 */
export function QualityTabsSkeleton({ current }: { current: QualityTab }) {
  return (
    <TabNavSkeleton
      label="Quality sections"
      labels={TABS.map(qualityTabLabel)}
      active={Math.max(0, TABS.indexOf(current))}
    />
  );
}
