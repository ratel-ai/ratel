export const SIDEBAR_COLLAPSED_COOKIE = "ratel_sidebar_collapsed";

const COOKIE_MAX_AGE_SECONDS = 31_536_000;

export function parseSidebarCollapsedCookie(value: string | null | undefined): boolean {
  return value === "1";
}

export function serializeSidebarCollapsedCookie(collapsed: boolean): string {
  return [
    `${SIDEBAR_COLLAPSED_COOKIE}=${collapsed ? "1" : "0"}`,
    "Path=/",
    `Max-Age=${COOKIE_MAX_AGE_SECONDS}`,
    "SameSite=Lax",
  ].join("; ");
}

/**
 * The html attribute that says the rail is collapsed, for what draws the rail before the shell
 * reads the cookie (the console's skeleton, `[data-rail=collapsed]`); none when it is expanded.
 */
export function railAttributes(cookieStore: { get(name: string): { value: string } | undefined }): {
  "data-rail"?: "collapsed";
} {
  return parseSidebarCollapsedCookie(cookieStore.get(SIDEBAR_COLLAPSED_COOKIE)?.value)
    ? { "data-rail": "collapsed" }
    : {};
}
