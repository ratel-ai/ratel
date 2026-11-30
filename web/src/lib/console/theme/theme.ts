/**
 * The console's theme choice (System, Light or Dark), kept in the `ratel-theme` cookie, and the
 * html attributes it gives. Pure: the root layout and the account menu share it. The `lightTheme`
 * flag gates the whole switch; with it off the html gets no theme attribute and the page is the
 * dark it always was.
 */

export const THEME_CHOICES = ["system", "light", "dark"] as const;

export type ThemeChoice = (typeof THEME_CHOICES)[number];
export type Theme = "light" | "dark";

export const THEME_COOKIE = "ratel-theme";

const COOKIE_MAX_AGE_SECONDS = 31_536_000;

/** The default: dark, as the console was before the switch. */
const DEFAULT_CHOICE: ThemeChoice = "dark";

/**
 * Runs in the head before paint while the flag is on. For System it sets `data-theme` from
 * prefers-color-scheme, and again each time the operating system changes it.
 */
export const THEME_SCRIPT = `(function(){var d=document.documentElement,m=matchMedia("(prefers-color-scheme: light)");function a(){if(d.dataset.themeChoice==="system")d.dataset.theme=m.matches?"light":"dark"}a();m.addEventListener("change",a)})()`;

/** The html attributes for a choice; none with the flag off. System renders dark until the script runs. */
export function htmlThemeAttributes(
  choice: ThemeChoice,
  flagOn: boolean,
): { "data-theme"?: Theme; "data-theme-choice"?: ThemeChoice } {
  if (!flagOn) return {};
  return { "data-theme": resolveTheme(choice, false), "data-theme-choice": choice };
}

/** The stored choice; dark when the cookie is missing or holds anything else. */
export function parseThemeCookie(value: string | null | undefined): ThemeChoice {
  return THEME_CHOICES.find((choice) => choice === value) ?? DEFAULT_CHOICE;
}

export function serializeThemeCookie(choice: ThemeChoice): string {
  return [
    `${THEME_COOKIE}=${choice}`,
    "Path=/",
    `Max-Age=${COOKIE_MAX_AGE_SECONDS}`,
    "SameSite=Lax",
  ].join("; ");
}

/** The theme a choice shows: System follows the operating system's preference. */
export function resolveTheme(choice: ThemeChoice, prefersLight: boolean): Theme {
  if (choice === "system") return prefersLight ? "light" : "dark";
  return choice;
}
