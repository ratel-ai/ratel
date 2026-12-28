import { meets } from "./first-view";
import type { MapSystem } from "./model";
import type { Box } from "./names";

/**
 * Which names show. As on a real map, two names never lie on each other, and none lies under a
 * control: the less important one goes away.
 */

/** A name goes away when another one is nearer than this, and comes back with a little more space, in px. */
const FREE = { away: 2, back: 6 } as const;

export interface NameLetters {
  id: string;
  /** The box of each row. */
  letters: readonly Box[];
}

/** The last systems first, then the ones that need a look, then the ones with the most calls. */
export function namesByWeight(systems: readonly MapSystem[]): string[] {
  const rank = ({ plate, unhealthy }: MapSystem) => (plate === null ? 0 : unhealthy ? 1 : 2);
  return [...systems]
    .sort((a, b) => rank(a) - rank(b) || b.count - a.count || a.id.localeCompare(b.id))
    .map((system) => system.id);
}

/**
 * The names with room. `names` are in the order of their weight, and `shown` are the ones of the
 * frame before. `need` is 2 for a name under the pointer or the focus, which always shows, 1 for a
 * system on its path, and 0 for all others.
 */
export function namesWithRoom(
  names: readonly NameLetters[],
  shown: ReadonlySet<string>,
  controls: readonly Box[],
  need: (id: string) => 0 | 1 | 2,
): Set<string> {
  const taken: Box[] = [];
  const free = new Set<string>();
  for (const { id, letters } of [...names].sort((a, b) => need(b.id) - need(a.id))) {
    const more = shown.has(id) ? FREE.away : FREE.back;
    const hidden =
      need(id) !== 2 &&
      letters.some((box) => {
        const wide = {
          x: box.x - more,
          y: box.y - more,
          w: box.w + 2 * more,
          h: box.h + 2 * more,
        };
        return (
          controls.some((control) => meets(control, box)) ||
          taken.some((other) => meets(other, wide))
        );
      });
    if (hidden) continue;
    free.add(id);
    taken.push(...letters);
  }
  return free;
}
