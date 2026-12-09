/**
 * The turns a trace page shows on top of a long session: the first and the
 * last, and the ones around the current turn, with a gap for the rest. A
 * session of 100 turns then takes one line, not six.
 */

export type TurnWindowItem = number | "gap";

/** Turns shown on each side of the current one. */
const AROUND = 3;
/** Turns shown at each end when no turn is current. */
const ENDS = 4;
/** Up to this many turns, all of them show. */
const ALL_UP_TO = 15;

export function turnWindow(turns: readonly number[], current: number | null): TurnWindowItem[] {
  if (turns.length <= ALL_UP_TO) return [...turns];
  const last = turns.length - 1;
  const at = current === null ? -1 : turns.indexOf(current);
  const keep = (position: number) =>
    position === 0 ||
    position === last ||
    (at < 0 ? position < ENDS || position > last - ENDS : Math.abs(position - at) <= AROUND);
  const items: TurnWindowItem[] = [];
  let hidden: number[] = [];
  const flush = () => {
    // A gap never stands for one turn: that turn shows instead.
    if (hidden.length === 1) items.push(turns[hidden[0]]);
    else if (hidden.length > 1) items.push("gap");
    hidden = [];
  };
  turns.forEach((turn, position) => {
    if (keep(position)) {
      flush();
      items.push(turn);
    } else {
      hidden.push(position);
    }
  });
  flush();
  return items;
}
