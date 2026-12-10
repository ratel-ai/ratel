/**
 * Boxes on the screen, for a card that goes to the background with the member's reply
 * (`minimize.ts`): what a box is, and where the floating agent's pill rests. Plain numbers; the
 * component reads the boxes from the page.
 */

/** A box on the screen, as `getBoundingClientRect` gives it. */
export type Box = { left: number; top: number; width: number; height: number };

/**
 * Where a box rests once the `translate` it has now is gone. The pill is measured while its
 * widget is still on its way in (a hidden widget sits lower and comes up as it shows): the copy
 * must land where the pill will be. `translate` is the computed CSS value, `none` or one to three
 * lengths in px.
 */
export function restingBox(box: Box, translate: string): Box {
  const [x = 0, y = 0] = translate
    .trim()
    .split(/\s+/)
    .map((length) => Number.parseFloat(length));
  const moved = Number.isFinite(x) && Number.isFinite(y);
  // Field by field: a box that the browser measured has no fields of its own to copy.
  return {
    left: box.left - (moved ? x : 0),
    top: box.top - (moved ? y : 0),
    width: box.width,
    height: box.height,
  };
}
