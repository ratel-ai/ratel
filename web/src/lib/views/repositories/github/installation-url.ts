import type { AccountType } from "./port";

export type InstallationSettingsTarget = {
  /** The login of the user or organization the App is installed on. */
  account: string;
  /** Null when GitHub did not say (no repository of the installation answered). */
  accountType: AccountType | null;
  installationId: number;
};

/**
 * The GitHub page where people change an installation's repositories. GitHub serves an
 * organization's installation under `/organizations/<login>/settings`; the personal path answers
 * 404 for it. An installation of unknown type keeps the personal path.
 */
export function installationSettingsUrl(target: InstallationSettingsTarget): string {
  const path = `settings/installations/${target.installationId}`;
  return target.accountType === "Organization"
    ? `https://github.com/organizations/${encodeURIComponent(target.account)}/${path}`
    : `https://github.com/${path}`;
}
