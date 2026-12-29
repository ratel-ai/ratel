/**
 * What the setup cards offer for GitHub and Slack, from the data that these features already keep.
 * Pure: the cards read the data, these decide.
 */

type Repository = { repositoryId: number; fullName: string };

/**
 * The repositories to pick from on the GitHub card; null while the card connects GitHub: only an
 * admin of the organization links a repository, and the App must be installed first.
 */
export function repositoriesToLink(input: {
  isAdmin: boolean;
  /** The GitHub App exists on this deployment. */
  appReady: boolean;
  /** The installations granted to the project. */
  installations: number;
  linked: readonly Repository[];
  /** Repositories that the installations reach and that the project does not link yet. */
  available: readonly Repository[];
}): Repository[] | null {
  const { isAdmin, appReady, installations, linked, available } = input;
  if (!isAdmin || !appReady || installations === 0 || linked.length > 0) return null;
  return available.map(({ repositoryId, fullName }) => ({ repositoryId, fullName }));
}

/**
 * What the watch card offers for Slack while the project has no channel: to pick one, to connect
 * Slack, or nothing. Both are for an admin of the organization only.
 */
export function slackOffer(input: {
  isAdmin: boolean;
  /** The organization has a connection whose token still works. */
  connected: boolean;
  /** This deployment can keep secrets. */
  canStore: boolean;
  /** There is an app to install. */
  configured: boolean;
}): "pick" | "connect" | null {
  if (!input.isAdmin) return null;
  if (input.connected) return "pick";
  return input.canStore && input.configured ? "connect" : null;
}
