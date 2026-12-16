/** What a unit of a live card is, to find it again in the next version. */
export interface UnitId {
  /** stats, chart, table, run, health, dashboard. */
  kind: string;
  /** What it shows: its title, the run's trace or the dashboard. */
  exact: string;
}

/**
 * The keys of a version's units, so a unit that stays is the same element and morphs: first the
 * earlier unit of the same kind that shows the same thing, then the next earlier one of the same
 * kind, in order. Each earlier unit is used once; a unit with no match gets a new key.
 */
export function matchUnits(
  before: readonly { key: string; id: UnitId }[],
  ids: readonly UnitId[],
  fresh: (kind: string) => string,
): string[] {
  const taken = new Set<string>();
  const keys: (string | null)[] = ids.map((id) => {
    const hit = before.find(
      (unit) => !taken.has(unit.key) && unit.id.kind === id.kind && unit.id.exact === id.exact,
    );
    if (hit) taken.add(hit.key);
    return hit?.key ?? null;
  });
  return ids.map((id, at) => {
    const known = keys[at];
    if (known) return known;
    const hit = before.find((unit) => !taken.has(unit.key) && unit.id.kind === id.kind);
    if (!hit) return fresh(id.kind);
    taken.add(hit.key);
    return hit.key;
  });
}
