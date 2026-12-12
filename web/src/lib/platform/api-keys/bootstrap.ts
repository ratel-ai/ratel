import { and, asc, eq } from "drizzle-orm";
import { hashApiKey } from "@/lib/platform/api-keys";
import type { getDb } from "@/lib/platform/db/client";
import { apiKeys, projects } from "@/lib/platform/projects/schema";

/**
 * The bootstrap API key (`RATEL_BOOTSTRAP_API_KEY`): a key the operator or a CI job chooses, made
 * usable at boot with no browser. The boot stores its hash in the organization's oldest project,
 * and makes a project named "Default" first when the organization has none. Each later boot finds
 * the hash and does nothing, so a restart never makes a second project or key, and a key revoked
 * in the console stays revoked. The key itself is never stored and never logged.
 */

export type BootstrapKeyDb = Pick<ReturnType<typeof getDb>, "select" | "insert">;

export type BootstrapKeyResult = "exists" | "created" | "invalid";

/** The project made when the organization has none. */
export const BOOTSTRAP_PROJECT = { name: "Default", slug: "default" } as const;

/** The name the key gets in Settings › API keys. */
export const BOOTSTRAP_KEY_NAME = "Bootstrap";

/** `rtl_` and at least 32 characters a key may hold, as `generateApiKey` makes. */
const KEY_SHAPE = /^rtl_[A-Za-z0-9_-]{32,}$/;

/** Why a bootstrap key is refused, or null. Never quotes the key. */
export function bootstrapKeyProblem(plaintext: string): string | null {
  if (!KEY_SHAPE.test(plaintext)) {
    return "it must start with rtl_ and have at least 32 more letters, digits, - or _ (for example: printf 'rtl_%s' \"$(openssl rand -hex 24)\").";
  }
  return null;
}

export async function bootstrapApiKey(
  db: BootstrapKeyDb,
  organizationId: string,
  plaintext: string | undefined,
  log: { info(message: string): void; warn(message: string): void },
): Promise<BootstrapKeyResult | "unset"> {
  if (!plaintext) return "unset";
  const problem = bootstrapKeyProblem(plaintext);
  if (problem) {
    log.warn(`API key: RATEL_BOOTSTRAP_API_KEY was not used: ${problem}`);
    return "invalid";
  }
  const keyHash = hashApiKey(plaintext);
  const [known] = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, keyHash))
    .limit(1);
  if (known) return "exists";

  const project = await bootstrapProject(db, organizationId);
  const inserted = await db
    .insert(apiKeys)
    .values({
      projectId: project.id,
      name: BOOTSTRAP_KEY_NAME,
      keyHash,
      keyPrefix: plaintext.slice(0, "rtl_".length + 8),
    })
    // Another process stored it first.
    .onConflictDoNothing({ target: apiKeys.keyHash })
    .returning({ id: apiKeys.id });
  if (inserted.length === 0) return "exists";
  log.info(
    `API key: stored RATEL_BOOTSTRAP_API_KEY in project "${project.name}" (${project.slug}). Revoke it in Settings › API keys.`,
  );
  return "created";
}

/** The organization's oldest real project, or a new "Default" one. */
async function bootstrapProject(
  db: BootstrapKeyDb,
  organizationId: string,
): Promise<{ id: string; name: string; slug: string }> {
  const columns = { id: projects.id, name: projects.name, slug: projects.slug };
  const [oldest] = await db
    .select(columns)
    .from(projects)
    .where(and(eq(projects.organizationId, organizationId), eq(projects.isDemo, false)))
    .orderBy(asc(projects.createdAt))
    .limit(1);
  if (oldest) return oldest;
  await db
    .insert(projects)
    .values({ organizationId, ...BOOTSTRAP_PROJECT })
    // Another process made it first.
    .onConflictDoNothing({ target: [projects.organizationId, projects.slug] });
  const [made] = await db
    .select(columns)
    .from(projects)
    .where(
      and(eq(projects.organizationId, organizationId), eq(projects.slug, BOOTSTRAP_PROJECT.slug)),
    )
    .limit(1);
  if (!made) throw new Error("API key: the Default project could not be made.");
  return made;
}
