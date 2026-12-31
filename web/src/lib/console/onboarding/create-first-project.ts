import type { ActingAs } from "@/lib/contracts/session";
import { SUPPORT_SESSION_RESTRICTED_MESSAGE } from "@/lib/platform/api-key-actions";
import type { GeneratedApiKey } from "@/lib/platform/api-keys";
import {
  billableProjectCount,
  type OrgLimitView,
  type QuotaResult,
} from "@/lib/platform/entitlements";
import { slugify } from "@/lib/platform/organization";
import type { trackProductEvent } from "@/lib/platform/telemetry";

/**
 * The first-project step of onboarding: a name becomes a project and its first API key in one
 * go, and the key's plaintext comes back once for the reveal. Upstream keeps this inside the
 * server action; here it sits behind injected dependencies so the refusals (a support session,
 * the plan's cap, a stale session) are tested without a database or the composition.
 */

/** The refusal for a reader who may use its projects but not create one (the demo visitor). */
const NO_NEW_PROJECTS =
  "This sign-in opens the sample project only. To create your own project, sign in as an admin.";

export type CreateProjectState =
  | null
  | { ok: false; error: string }
  | {
      ok: true;
      id: string;
      name: string;
      slug: string;
      apiKey: string;
      /** Whether the edition kept the key, so the reveal says it can be shown again later. */
      keyRevealable: boolean;
    };

export { SUPPORT_SESSION_RESTRICTED_MESSAGE } from "@/lib/platform/api-key-actions";

type FirstProjectOrganization = OrgLimitView & { slug: string };

export type FirstProjectSession = {
  user: { externalId: string };
  organization: FirstProjectOrganization;
  /** Every organization the reader belongs to; a requested one must be among them. */
  memberships?: readonly { organization: FirstProjectOrganization }[];
};

export type CreateFirstProjectDeps = {
  /** Whether a database is connected; checked after the name, as upstream does. */
  dbConfigured: () => boolean;
  /** The session, null when signed out. */
  session: () => Promise<FirstProjectSession | null>;
  /** The session port's support session; any value refuses the write. */
  actingAs: () => Promise<ActingAs>;
  /** `SessionPort.mayCreateProjects`: false refuses the project and its key. Absent: allowed. */
  mayCreateProjects?: () => Promise<boolean>;
  listProjects: (organizationId: string) => Promise<{ slug: string; isDemo?: boolean | null }[]>;
  createProject: (input: { organizationId: string; name: string; slug: string }) => Promise<{
    id: string;
    name: string;
    slug: string;
  }>;
  createApiKey: (input: {
    projectId: string;
    name: string;
    keyHash: string;
    keyPrefix: string;
  }) => Promise<{ id: string }>;
  /**
   * The edition's rule on its own fields of the welcome card (`onboardingPlan.checkWelcome`): a
   * refusal makes nothing. Absent: nothing to check.
   */
  checkWelcome?: (input: {
    organization: FirstProjectOrganization;
    externalId: string;
  }) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Why the organization may not be given a new key now, or null. A project comes with one. */
  keyCreationRefusal: (organizationId: string) => Promise<string | null>;
  generateApiKey: () => GeneratedApiKey;
  /**
   * Hands the new key to an edition that keeps keys for a later reveal; resolves to whether it
   * was kept. Absent: the key is stored as hash and prefix only and shown once.
   */
  keepApiKeySecret?: (keyId: string, plaintext: string) => Promise<boolean>;
  checkQuota: (organization: OrgLimitView, key: "maxProjects", currentCount: number) => QuotaResult;
  track: typeof trackProductEvent;
  /**
   * Renames the workspace as its settings do (`CompositionPorts.workspaceName`), when the first
   * project comes with a workspace name. Absent: the name is not asked for, and is ignored.
   */
  renameWorkspace?: (input: {
    organizationId: string;
    name: string;
    externalId: string;
  }) => Promise<{ ok: true } | { ok: false; error: string }>;
};

/** Ensure the slug is unique within the account's projects (append -2, -3, …). */
function uniqueSlug(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** What `createProjectWithoutKey` needs: the console's deps without the key's. */
export type CreateProjectDeps = Omit<
  CreateFirstProjectDeps,
  "createApiKey" | "generateApiKey" | "keepApiKeySecret"
>;

export type CreateProjectWithoutKeyState =
  | { ok: false; error: string }
  | { ok: true; id: string; name: string; slug: string; organizationId: string };

type Created = {
  ok: true;
  project: { id: string; name: string; slug: string };
  organizationId: string;
  actor: { externalId: string; orgId: string };
};

/** The project with the console's rules and refusals; its key is the caller's. */
async function createProject(
  input: { name: string; organizationId?: string; workspaceName?: string },
  deps: CreateProjectDeps,
): Promise<{ ok: false; error: string } | Created> {
  const name = input.name.trim();
  if (name.length < 2) {
    return { ok: false, error: "Give your project a name (at least 2 characters)." };
  }
  if (name.length > 60) {
    return { ok: false, error: "Name is too long (max 60 characters)." };
  }
  const workspaceName = input.workspaceName?.trim();
  if (input.workspaceName !== undefined && !workspaceName) {
    return { ok: false, error: "Give your workspace a name." };
  }
  if (!deps.dbConfigured()) {
    return {
      ok: false,
      error: "The database isn't connected yet. Please try again shortly.",
    };
  }
  if (await deps.actingAs()) {
    return { ok: false, error: SUPPORT_SESSION_RESTRICTED_MESSAGE };
  }
  if (deps.mayCreateProjects && !(await deps.mayCreateProjects())) {
    return { ok: false, error: NO_NEW_PROJECTS };
  }

  const session = await deps.session();
  if (!session) {
    return { ok: false, error: "Your session has expired. Sign in again." };
  }
  // Upstream's `sessionForOrganization`: the active organization, or any other the reader belongs to.
  const organization =
    !input.organizationId || input.organizationId === session.organization.id
      ? session.organization
      : session.memberships?.find((m) => m.organization.id === input.organizationId)?.organization;
  if (!organization) {
    return { ok: false, error: "Organization not found." };
  }
  const actor = { externalId: session.user.externalId, orgId: organization.id };

  // Before the project: one that can never get a key would be of no use.
  const refusal = await deps.keyCreationRefusal(organization.id);
  if (refusal) return { ok: false, error: refusal };

  const base = slugify(name) || "agent";
  const existing = await deps.listProjects(organization.id);

  // Enforce the plan's project cap through the entitlements port (unlimited in this edition).
  const quota = deps.checkQuota(organization, "maxProjects", billableProjectCount(existing));
  if (!quota.ok) {
    await deps.track("quota_limit_hit", actor, { limit: "maxProjects", cap: quota.limit });
    return { ok: false, error: quota.message };
  }

  // Before anything is made or renamed: a refusal leaves nothing half done.
  const welcome = await deps.checkWelcome?.({
    organization,
    externalId: session.user.externalId,
  });
  if (welcome && !welcome.ok) return welcome;

  // The workspace is named with its first project only (the sample does not count), before the
  // project, so a name the edition refuses leaves nothing half done.
  const firstOwn = !existing.some((p) => !p.isDemo);
  if (workspaceName && firstOwn && deps.renameWorkspace) {
    const renamed = await deps.renameWorkspace({
      organizationId: organization.id,
      name: workspaceName,
      externalId: session.user.externalId,
    });
    if (!renamed.ok) return renamed;
  }

  const taken = new Set(existing.map((p) => p.slug));
  const slug = uniqueSlug(base, taken);

  const project = await deps.createProject({ organizationId: organization.id, name, slug });
  await deps.track(
    "project_created",
    { ...actor, projectId: project.id },
    { project_slug: project.slug },
  );
  return { ok: true, project, organizationId: organization.id, actor };
}

/**
 * The project alone, for an agent over MCP (`create_project`): the console's rules, cap and
 * refusals, and no key. The agent's project key comes from `ratel connect`, never from MCP.
 */
export async function createProjectWithoutKey(
  input: { name: string; organizationId?: string; workspaceName?: string },
  deps: CreateProjectDeps,
): Promise<CreateProjectWithoutKeyState> {
  const created = await createProject(input, deps);
  if (!created.ok) return created;
  const { project, organizationId } = created;
  return { ok: true, id: project.id, name: project.name, slug: project.slug, organizationId };
}

export async function createFirstProject(
  input: { name: string; organizationId?: string; workspaceName?: string },
  deps: CreateFirstProjectDeps,
): Promise<CreateProjectState> {
  const created = await createProject(input, deps);
  if (!created.ok) return created;
  const { project, actor } = created;

  // The core stores hash and prefix only; an edition that keeps keys gets the plaintext sealed.
  const key = deps.generateApiKey();
  const stored = await deps.createApiKey({
    projectId: project.id,
    name: "Default",
    keyHash: key.hash,
    keyPrefix: key.prefix,
  });
  const keyRevealable = (await deps.keepApiKeySecret?.(stored.id, key.plaintext)) ?? false;
  await deps.track(
    "api_key_created",
    { ...actor, projectId: project.id },
    { key_prefix: key.prefix, named: true, expires_in: "never" },
  );

  // Agent health is on for every project in this edition, so the reveal always explains what is read.
  return {
    ok: true,
    id: project.id,
    name: project.name,
    slug: project.slug,
    apiKey: key.plaintext,
    keyRevealable,
  };
}
