import { FixesSkeleton } from "@/components/console/fixes/FixesSkeleton";

/**
 * Improvements has no page of its own: the rail's Improvements row and every Improvements crumb
 * lead to `/improvement`, which lands on Fixes, so Fixes' skeleton is what a click there should
 * show. Adaptive ranking draws its own (RankingSkeleton) and the rest only redirect.
 */
export default function ImprovementLoading() {
  return <FixesSkeleton />;
}
