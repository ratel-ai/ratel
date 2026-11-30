import { track } from "@/lib/platform/track-client";
import { resolveTheme, serializeThemeCookie, type ThemeChoice } from "./theme";

/**
 * In the browser: store a choice in the cookie and show it at once, with no reload. The head
 * script (`THEME_SCRIPT`) keeps System in step with the operating system from then on.
 */
export function chooseTheme(choice: ThemeChoice): void {
  // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is not in every supported browser
  document.cookie = serializeThemeCookie(choice);
  const root = document.documentElement;
  root.dataset.themeChoice = choice;
  root.dataset.theme = resolveTheme(
    choice,
    window.matchMedia("(prefers-color-scheme: light)").matches,
  );
  track("feature.lightTheme.changed", { theme: choice });
}
