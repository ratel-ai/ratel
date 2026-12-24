import type { GithubInstallationOfferRow, OrganizationGithubInstallationRow } from "./schema";
import type { GrantInput } from "./setup";
import type { DisconnectResult } from "./store";

/**
 * The GitHub connection of a Ratel organization: the App installations its members connected.
 * Each project of the organization sees them and links its own repositories from them
 * (`links.ts`). An installation comes in through the setup callback (`setup.ts`): after an
 * install, after GitHub's `Configure` of an installation that exists, or from the in-app `Use an
 * existing installation`, which offers the person's installations to pick one here.
 */
export type ConnectionDeps = {
  /** The organization of the project when the person is a member of it, else null. */
  organizationOf(userId: string, projectId: string): Promise<string | null>;
  /** The person's offer while it lives, else null. */
  findOffer(offerId: string, userId: string): Promise<GithubInstallationOfferRow | null>;
  grantInstallation(input: GrantInput): Promise<void>;
  organizationInstallations(organizationId: string): Promise<OrganizationGithubInstallationRow[]>;
  disconnect(organizationId: string, installationId: number): Promise<DisconnectResult>;
};

/** One installation of an offer, as the console lists it. */
export type OfferedInstallation = {
  installationId: number;
  account: string;
  /** The organization already has it: connecting it again adds the person's repositories. */
  connected: boolean;
};

export type ConnectResult =
  | { ok: true; installationId: number; account: string }
  | { ok: false; reason: "no_offer" | "not_member" | "not_offered" };

/**
 * Connects one installation of the person's offer to the organization of the project. The offer
 * holds only what GitHub listed with the person's own token, so the person picks among the
 * installations they can access; nobody else, and no other organization, reads it.
 */
export async function connectOfferedInstallation(
  input: { offerId: string; installationId: number; userId: string; projectId: string },
  deps: ConnectionDeps,
): Promise<ConnectResult> {
  const offer = await liveOffer(input, deps);
  if (!offer.ok) return offer;
  const installation = offer.row.installations.find(
    (candidate) => candidate.id === input.installationId,
  );
  if (!installation) return { ok: false, reason: "not_offered" };
  await deps.grantInstallation({
    organizationId: offer.row.organizationId,
    installationId: installation.id,
    account: installation.account,
    repositoryIds: installation.repositoryIds,
    grantedBy: input.userId,
  });
  return { ok: true, installationId: installation.id, account: installation.account };
}

/** The installations of the person's offer, or null when the offer is not theirs to read. */
export async function offeredInstallations(
  input: { offerId: string; userId: string; projectId: string },
  deps: ConnectionDeps,
): Promise<OfferedInstallation[] | null> {
  const offer = await liveOffer(input, deps);
  if (!offer.ok) return null;
  const connected = new Set(
    (await deps.organizationInstallations(offer.row.organizationId)).map(
      (row) => row.installationId,
    ),
  );
  return offer.row.installations.map((installation) => ({
    installationId: installation.id,
    account: installation.account,
    connected: connected.has(installation.id),
  }));
}

/**
 * Takes an installation away from the organization. Refused while a project of the organization
 * links a repository through it (the result names those projects): unlink them first, so that
 * nothing is unlinked, and no CI key revoked, in a project the person did not look at.
 */
export function disconnectInstallation(
  input: { organizationId: string; installationId: number },
  deps: ConnectionDeps,
): Promise<DisconnectResult> {
  return deps.disconnect(input.organizationId, input.installationId);
}

/** The offer, when it is the person's, alive, and of the organization they are a member of now. */
async function liveOffer(
  input: { offerId: string; userId: string; projectId: string },
  deps: ConnectionDeps,
): Promise<
  { ok: true; row: GithubInstallationOfferRow } | { ok: false; reason: "no_offer" | "not_member" }
> {
  const row = await deps.findOffer(input.offerId, input.userId);
  if (!row) return { ok: false, reason: "no_offer" };
  const organizationId = await deps.organizationOf(input.userId, input.projectId);
  if (!organizationId || organizationId !== row.organizationId) {
    return { ok: false, reason: "not_member" };
  }
  return { ok: true, row };
}
