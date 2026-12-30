import type { CSSProperties } from "react";

/**
 * The papers: the grounds of a card's message and of the edges of a pile (DESIGN.md, Papers), the
 * same in both themes. A paper gives the semantic tokens their values on it, so a button, a text or
 * a focus ring on a paper is the same component as everywhere. `test/paper.test.ts` holds each one
 * to its contrast.
 */

export type Paper = "indigo" | "teal" | "coral" | "evergreen" | "cream" | "night";

export type PaperColors = {
  scheme: "dark" | "light";
  paper: string;
  /** The lines of a picture, its highlights, its data, and the one thing it is about. */
  ink: string;
  light: string;
  mark: string;
  accent: string;
  text: string;
  /** Second words: the subject, the age, a sentence. */
  quiet: string;
  button: string;
  buttonHover: string;
  buttonText: string;
  hover: string;
  selected: string;
  field: string;
  fieldText: string;
  fieldQuiet: string;
  success: string;
  warning: string;
  danger: string;
  info: string;
  /** The light on the top edge of the paper. */
  edge: string;
};

export const PAPERS: Readonly<Record<Paper, PaperColors>> = {
  indigo: {
    scheme: "dark",
    paper: "#1a1160",
    ink: "#a79bff",
    light: "#f1e7d3",
    mark: "#f1e7d3",
    accent: "#ff7a50",
    text: "#f6efe0",
    quiet: "#c5bdf2",
    button: "#eee3ce",
    buttonHover: "#fbf4e6",
    buttonText: "#140a4a",
    hover: "#312970",
    selected: "#3f3779",
    field: "#f3ead8",
    fieldText: "#140a4a",
    fieldQuiet: "#554d85",
    success: "#7fdca2",
    warning: "#f0c36a",
    danger: "#ff9fab",
    info: "#9fd3d3",
    edge: "rgb(255 255 255 / 0.16)",
  },
  teal: {
    scheme: "light",
    paper: "#7fa6a4",
    ink: "#07231f",
    light: "#f3ead8",
    mark: "#07231f",
    accent: "#ed5126",
    text: "#071f1b",
    quiet: "#153a35",
    button: "#071f1b",
    buttonHover: "#12332d",
    buttonText: "#f3ead8",
    hover: "#8cafad",
    selected: "#93b4b3",
    field: "#f3ead8",
    fieldText: "#071f1b",
    fieldQuiet: "#3c5a4e",
    success: "#0b3d1e",
    warning: "#4a2c00",
    danger: "#6d0a22",
    info: "#0d3a46",
    edge: "rgb(255 255 255 / 0.3)",
  },
  coral: {
    scheme: "light",
    paper: "#ee5a2f",
    ink: "#1c0b05",
    light: "#fff0dc",
    mark: "#1c0b05",
    accent: "#fff0dc",
    text: "#170803",
    quiet: "#431507",
    button: "#170803",
    buttonHover: "#33150a",
    buttonText: "#fff0dc",
    hover: "#f06b44",
    selected: "#f17450",
    field: "#fff0dc",
    fieldText: "#170803",
    fieldQuiet: "#6f4436",
    success: "#052a12",
    warning: "#351c00",
    danger: "#4a0214",
    info: "#0a2430",
    edge: "rgb(255 255 255 / 0.3)",
  },
  evergreen: {
    scheme: "dark",
    paper: "#03382d",
    ink: "#cfe0c8",
    light: "#f3ead8",
    mark: "#f3ead8",
    accent: "#ff7a50",
    text: "#f3ead8",
    quiet: "#b4cabc",
    button: "#eee3ce",
    buttonHover: "#fbf4e6",
    buttonText: "#062a20",
    hover: "#1c4c42",
    selected: "#2b584f",
    field: "#f3ead8",
    fieldText: "#06291f",
    fieldQuiet: "#3c5a4e",
    success: "#7fd9a0",
    warning: "#efc06a",
    danger: "#ffb0ba",
    info: "#9cd0d0",
    edge: "rgb(255 255 255 / 0.14)",
  },
  cream: {
    scheme: "light",
    paper: "#ece2cf",
    ink: "#023a2e",
    light: "#fffaf0",
    mark: "#023a2e",
    // A step darker than the brand's coral, which has 2.8:1 on this paper.
    accent: "#df4418",
    text: "#06291f",
    quiet: "#3c5a4e",
    button: "#023a2e",
    buttonHover: "#0b4a3b",
    buttonText: "#f6eeda",
    hover: "#e0d7c5",
    selected: "#d7cebc",
    field: "#fffaf0",
    fieldText: "#06291f",
    fieldQuiet: "#3c5a4e",
    success: "#17683a",
    warning: "#744800",
    danger: "#a81838",
    info: "#285f60",
    edge: "rgb(255 255 255 / 0.5)",
  },
  night: {
    scheme: "dark",
    paper: "#0f1312",
    ink: "#8f9a94",
    light: "#eee3ce",
    mark: "#eee3ce",
    accent: "#ed5126",
    text: "#f0f1ee",
    quiet: "#aaafab",
    button: "#eee3ce",
    buttonHover: "#fbf4e6",
    buttonText: "#10201a",
    hover: "#272b2a",
    selected: "#353938",
    field: "#eee3ce",
    fieldText: "#10201a",
    fieldQuiet: "#4d5551",
    success: "#5dbf82",
    warning: "#e0ae4f",
    danger: "#ff8b99",
    info: "#8fbcbc",
    edge: "rgb(255 255 255 / 0.12)",
  },
};

/**
 * The ground of what shows only a paper's color: an edge of a pile, a dot. Night is a step lighter
 * there in the dark theme, where its own color is almost the page's.
 */
export const paperEdge = (paper: Paper): string =>
  paper === "night" ? "var(--ds-night-edge)" : PAPERS[paper].paper;

/** The ground, and each token that a control on it reads. */
export function paperStyle(paper: Paper): CSSProperties {
  const c = PAPERS[paper];
  const line = (share: number) => `color-mix(in oklab, ${c.text} ${share}%, transparent)`;
  const subtle = (color: string) => `color-mix(in oklab, ${color} 14%, transparent)`;
  return {
    backgroundColor: c.paper,
    color: c.text,
    colorScheme: c.scheme,
    "--paper": c.paper,
    "--paper-ink": c.ink,
    "--paper-light": c.light,
    "--paper-mark": c.mark,
    "--paper-accent": c.accent,
    "--paper-edge": c.edge,
    "--paper-field-fg": c.fieldText,
    "--paper-field-quiet": c.fieldQuiet,
    "--ds-app": c.paper,
    "--ds-raised": c.paper,
    "--ds-hover": c.hover,
    "--ds-selected": c.selected,
    "--ds-field": c.field,
    "--ds-line": line(20),
    "--ds-line-strong": line(34),
    "--ds-line-active": line(60),
    "--ds-mark-track": c.selected,
    "--ds-fg": c.text,
    "--ds-fg-muted": c.quiet,
    "--ds-fg-subtle": c.quiet,
    "--ds-fg-faint": c.quiet,
    "--ds-accent": c.button,
    "--ds-accent-hover": c.buttonHover,
    "--ds-accent-fg": c.buttonText,
    "--ds-accent-text": c.text,
    "--ds-accent-link": c.text,
    "--ds-accent-mark": c.accent,
    "--ds-brand-cream": c.text,
    "--ds-focus": c.text,
    "--ds-success": c.success,
    "--ds-success-subtle": subtle(c.success),
    "--ds-warning": c.warning,
    "--ds-warning-subtle": subtle(c.warning),
    "--ds-danger": c.danger,
    "--ds-danger-subtle": subtle(c.danger),
    "--ds-info": c.info,
    "--ds-info-subtle": subtle(c.info),
    // Never `none`: it stands in a list with the focus ring, and would make the list invalid.
    "--ds-shadow-control": "0 0 #0000",
  } as CSSProperties;
}
