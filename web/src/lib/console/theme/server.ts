import { cookies } from "next/headers";
import { cache } from "react";
import { isDbConfigured } from "@/lib/platform/db/client";
import { featureEnabled, featureOffForAll } from "@/lib/platform/experimental-features";
import { getSessionContext } from "@/lib/platform/session";
import { parseThemeCookie, THEME_COOKIE, type ThemeChoice } from "./theme";

/** The reader's theme choice, or null when `lightTheme` is off for them. */
export type ThemeState = { choice: ThemeChoice } | null;

/**
 * Whether `lightTheme` is on for whoever reads this page and, if it is, their stored choice. Once
 * per request (React `cache`), shared by the root layout and the account menu. With the flag off
 * for everyone it reads neither the session nor the cookie, so the page renders as it always did.
 */
export const getThemeState = cache(async (): Promise<ThemeState> => {
  if (featureOffForAll("lightTheme")) return null;
  const session = isDbConfigured() ? await getSessionContext() : null;
  const on = await featureEnabled("lightTheme", {
    organizationId: session?.organization.id,
    actor: session?.user.externalId,
  });
  if (!on) return null;
  const cookieStore = await cookies();
  return { choice: parseThemeCookie(cookieStore.get(THEME_COOKIE)?.value) };
});
