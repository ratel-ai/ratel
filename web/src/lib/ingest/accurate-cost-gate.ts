import { experimentalFeatureEnabled } from "@/lib/platform/experimental-features";

/**
 * Whether ingest applies the accurateCostFigures fixes: the anchor rule (RP-1793) and the
 * vendor-prefix and letter-case price lookup (RP-1794). Ingest has no caller to ask per project, so
 * it reads the deployment setting (`FF_ACCURATE_COST_FIGURES`). Off by default.
 */
export function accurateCostAtIngest(): boolean {
  return experimentalFeatureEnabled("accurateCostFigures");
}
