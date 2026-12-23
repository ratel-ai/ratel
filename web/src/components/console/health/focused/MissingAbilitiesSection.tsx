import { MissingAbilityList } from "@/components/console/health/focused/MissingAbilityList";
import type { MissingAbilities } from "@/lib/views/health/missing-abilities/model";

/** What people ask for and the agent cannot do, once it is read; nothing when no task ended so. */
export async function MissingAbilitiesSection({
  abilities,
}: {
  abilities: Promise<MissingAbilities | null>;
}) {
  const read = await abilities;
  if (!read || read.rows.length === 0) return null;
  return <MissingAbilityList abilities={read} />;
}
