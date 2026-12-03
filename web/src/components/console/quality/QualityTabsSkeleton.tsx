"use client";

import { TabNavSkeleton } from "@ratel/design-system/tabs";
import { usePathname } from "next/navigation";
import type { QualityTab } from "@/lib/views/quality/model";
import { qualityTabFromPath } from "@/lib/views/quality/tab-path";

/**
 * Quality's tabs while a tab loads: the real labels, the one the address lands on selected. One
 * skeleton serves every tab, so it reads the address to know which.
 */
export function QualityTabsSkeleton({
  tabs,
}: {
  tabs: readonly { tab: QualityTab; label: string }[];
}) {
  const current = qualityTabFromPath(usePathname() ?? "");
  return (
    <TabNavSkeleton
      label="Quality sections"
      labels={tabs.map(({ label }) => label)}
      active={Math.max(
        0,
        tabs.findIndex(({ tab }) => tab === current),
      )}
    />
  );
}
