/**
 * Where the GitHub setup callback may send the person back (`returnTo` of the install link). Only a
 * path of the same project on one of four pages passes: its Overview (where the setup cards are), the
 * repositories settings page (with an optional query), the sandbox wizard (`/sandbox-builds/new` and
 * its sub-paths) and the onboarding from before the cards (`/onboarding/<id>`, with an optional
 * `?step=`: an install that started there). Anything else, an
 * absolute URL, `//`, a backslash, a dot segment, an encoded character or a fragment, is refused:
 * no open redirect.
 */

/** A path segment of the wizard: letters, digits, `-` and `_` only (no dot segment, no encoding). */
const SEGMENT = "[A-Za-z0-9_-]+";
/** A query of plain pairs: no URL, no slash, no encoding. */
const QUERY = "(\\?[A-Za-z0-9_=&.-]*)?";

/** The path when it may be a landing of this project's setup, else null. */
export function safeReturnTo(projectId: string, raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 512) return null;
  if (!/^[A-Za-z0-9-]+$/.test(projectId)) return null;
  const root = `/project/${projectId}`;
  const allowed = [
    new RegExp(`^${root}$`),
    new RegExp(`^${root}/settings/repositories${QUERY}$`),
    new RegExp(`^${root}/sandbox-builds/new(/${SEGMENT})*${QUERY}$`),
    new RegExp(`^/onboarding/${projectId}(\\?step=${SEGMENT})?$`),
  ];
  return allowed.some((pattern) => pattern.test(raw)) ? raw : null;
}

/** Where the setup callback sends the person: `returnTo` when it passes, else the settings page. */
export function setupLanding(
  projectId: string,
  installationId: number,
  returnTo: string | null | undefined,
): string {
  const path = safeReturnTo(projectId, returnTo) ?? `/project/${projectId}/settings/repositories`;
  const installed = new URLSearchParams({ installed: String(installationId) });
  return `${path}${path.includes("?") ? "&" : "?"}${installed}`;
}
