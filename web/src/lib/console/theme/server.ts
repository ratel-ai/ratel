import { cookies } from "next/headers";
import { parseThemeCookie, THEME_COOKIE, type ThemeChoice } from "./theme";

/** The reader's stored theme choice, shared by the root layout and the account menu. */
export async function getThemeChoice(): Promise<ThemeChoice> {
  const cookieStore = await cookies();
  return parseThemeCookie(cookieStore.get(THEME_COOKIE)?.value);
}
