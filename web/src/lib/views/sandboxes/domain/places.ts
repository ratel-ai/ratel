/** What the container of one run used in its VM, and what the VM has. */
export type RunUsage = {
  memoryPeakBytes: number;
  cpuMs: number;
  wallMs: number;
  vmMemoryBytes: number;
  vmCpus: number;
};

/** Each VM takes this many runs at the same time from its start. */
export const FIRST_PLACES = 4;
/** The most runs that one VM takes at the same time. */
export const MAX_PLACES = 16;
/**
 * The runs of a VM may fill this share of its memory and of its CPUs, when each one uses as much as
 * the largest run so far. The rest is for Docker, and for a run that needs more than the runs before.
 */
const SHARE = 0.5;

/**
 * How many runs like this one a VM can take at the same time. With no reading it keeps the first
 * places: a container that ended before the reading, or a VM that cannot tell.
 */
export function placesFor(usage: RunUsage | null | undefined): number {
  if (!usage) return FIRST_PLACES;
  const byMemory = (SHARE * usage.vmMemoryBytes) / usage.memoryPeakBytes;
  const byCpu = (SHARE * usage.vmCpus * usage.wallMs) / usage.cpuMs;
  const places = Math.floor(Math.min(byMemory, byCpu));
  return Number.isNaN(places) ? FIRST_PLACES : Math.min(MAX_PLACES, Math.max(FIRST_PLACES, places));
}
