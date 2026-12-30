/** Writes to the page only when a value changes, so a frame that changes nothing costs nothing. */

type Styled = HTMLElement | SVGElement;

export type Write = (name: string, value: string) => void;

export function attributesOf(element: Element): Write {
  const known = new Map<string, string>();
  return (name, value) => {
    if (known.get(name) === value) return;
    known.set(name, value);
    element.setAttribute(name, value);
  };
}

/** An empty value removes the property. */
export function stylesOf(element: Styled): Write {
  const known = new Map<string, string>();
  return (name, value) => {
    if (known.get(name) === value) return;
    known.set(name, value);
    element.style.setProperty(name, value);
  };
}

/** A share from 0 to 1, as text. */
export const shareText = (value: number): string =>
  value >= 1 ? "1" : value <= 0 ? "0" : value.toFixed(3);

/** One element of the drawing that the loop writes. It is always there: React drew it. */
export function part<T extends Element = SVGElement>(root: ParentNode, selector: string): T {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`The map has no ${selector}`);
  return found;
}
