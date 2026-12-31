import type { PaperColors } from "@ratel/design-system/paper";

/**
 * What the press must know of a paper: the color of each ink, and how bright the paper and its inks
 * are. A plate asks for light, and the press finds the width of the line that gives it.
 */

/** The colors that a plate needs from a paper of the design system. */
export type PlateColors = Pick<PaperColors, "scheme" | "paper" | "ink" | "light" | "accent">;

export type Inks = {
  /** The dark lines, the bright ones, and what the brightest of them become. */
  dark: string;
  bright: string;
  peak: string;
  ink: string;
  accent: string;
  clear: string;
  /** Data that the picture is not about. It is never the accent, which on one paper is the light ink. */
  plain: string;
  /** The luminance of the paper, of the dark lines and of the bright ones. */
  tone: { paper: number; dark: number; bright: number };
  isDark: boolean;
  /** The light ink hardly shows on the paper. */
  isWeak: boolean;
};

type Rgb = [number, number, number];

/** On a dark paper the dark lines are the paper itself, in the shade: this share of its light. */
const SHADE = 0.6;
/** Below this contrast on the paper, the light ink cannot draw a small sign. */
const CLEAR = 1.7;

export function inksOf(colors: PlateColors): Inks {
  const isDark = colors.scheme === "dark";
  const paper = rgb(colors.paper);
  const dark: Rgb = isDark
    ? (paper.map((part) => Math.round(part * SHADE)) as Rgb)
    : rgb(colors.ink);
  const bright = isDark ? colors.ink : colors.light;
  const tone = {
    paper: luminance(paper),
    dark: Math.min(luminance(dark), luminance(paper) - 0.004),
    bright: luminance(rgb(bright)),
  };
  const isWeak = (luminance(rgb(colors.light)) + 0.05) / (tone.paper + 0.05) < CLEAR;
  return {
    dark: css(dark),
    bright,
    peak: colors.light,
    ink: colors.ink,
    accent: colors.accent,
    clear: isWeak ? colors.ink : colors.light,
    plain: isWeak || colors.light === colors.accent ? colors.ink : colors.light,
    tone,
    isDark,
    isWeak,
  };
}

/** The color at `t` from `a` to `b`. */
export function between(a: string, b: string, t: number): string {
  const [from, to] = [rgb(a), rgb(b)];
  return css(from.map((part, i) => Math.round(part + ((to[i] ?? 0) - part) * t)) as Rgb);
}

const css = ([r, g, b]: Rgb) => `rgb(${r},${g},${b})`;

export function rgb(color: string): Rgb {
  if (!color.startsWith("#")) return color.slice(4, -1).split(",").map(Number) as Rgb;
  const value = Number.parseInt(color.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function luminance(color: Rgb): number {
  const [r, g, b] = color.map((part) => {
    const c = part / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
