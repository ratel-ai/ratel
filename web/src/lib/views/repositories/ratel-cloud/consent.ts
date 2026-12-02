import { eq } from "drizzle-orm";
import { CLOUD_REMOTE_LIMITS } from "@/lib/contracts/cloud-remote";
import type { getDb } from "@/lib/platform/db/client";
import { ratelCloudProjectSettings } from "./schema";

/**
 * The per-project setting `Use Ratel Cloud for simulated sandboxes` (ADR-0015), off by default.
 * Only an open-source install with `RATEL_CLOUD_API_KEY` offers it. While it is on, the builder
 * and the simulator model of Ratel Cloud serve the project (`services.ts`). Turning it on records
 * who did it and when. The console (the wizard's Sandbox step, the Ratel Cloud settings section)
 * and MCP (`get_ratel_cloud_simulated`, `set_ratel_cloud_simulated`) call the same functions.
 */
export type RatelCloudConsent = { on: boolean; turnedOnBy: string | null; turnedOnAt: Date | null };

export type ConsentStore = {
  get(projectId: string): Promise<RatelCloudConsent>;
  set(projectId: string, on: boolean, by: string, at: Date): Promise<RatelCloudConsent>;
};

/** The setting as the console and MCP show it. */
export type RatelCloudSimulatedSetting = {
  on: boolean;
  turnedOnBy: string | null;
  /** ISO 8601. */
  turnedOnAt: string | null;
  disclosure: string;
};

export type SetRatelCloudSimulatedDeps = {
  consent: ConsentStore;
  /** Whether `RATEL_CLOUD_API_KEY` is set. */
  keySet: () => boolean;
  composition: "oss" | "cloud";
  now: () => Date;
};

export type SetRatelCloudSimulatedResult =
  | { ok: true; setting: RatelCloudSimulatedSetting }
  | { ok: false; reason: "no_key"; message: string };

/**
 * What goes to Ratel Cloud while the setting is on, as `pack.ts` packs the repository: the console
 * shows it next to the switch.
 */
export const RATEL_CLOUD_SIMULATED_DISCLOSURE = `Ratel Cloud gets the whole repository at the commit, with no files that can hold a secret, up to ${CLOUD_REMOTE_LIMITS.repositoryBytes / (1024 * 1024)} MiB. A larger repository goes as the folder of the agent, its entry point and the manifests at the root only. When the agent is at the root of a larger repository, nothing goes and the build fails. Redacted examples of traces and the tool calls also go to Ratel Cloud. Ratel Cloud builds the simulated sandbox from them and answers the simulated tool calls.`;

export const RATEL_CLOUD_SIMULATED_TITLE = "Use Ratel Cloud for simulated sandboxes";

export const NO_KEY_MESSAGE =
  "This install has no RATEL_CLOUD_API_KEY. Set it on the server to use Ratel Cloud for simulated sandboxes.";

/** Turns the setting on or off for one project. Only an install with the key can turn it on. */
export async function setRatelCloudSimulated(
  input: { projectId: string; on: boolean; by: string },
  deps: SetRatelCloudSimulatedDeps,
): Promise<SetRatelCloudSimulatedResult> {
  if (input.on && (!deps.keySet() || deps.composition === "cloud")) {
    return { ok: false, reason: "no_key", message: NO_KEY_MESSAGE };
  }
  const saved = await deps.consent.set(input.projectId, input.on, input.by, deps.now());
  return { ok: true, setting: settingView(saved) };
}

export function settingView(consent: RatelCloudConsent): RatelCloudSimulatedSetting {
  return {
    on: consent.on,
    turnedOnBy: consent.turnedOnBy,
    turnedOnAt: consent.turnedOnAt?.toISOString() ?? null,
    disclosure: RATEL_CLOUD_SIMULATED_DISCLOSURE,
  };
}

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert">;

export function createDrizzleConsentStore(db: Db): ConsentStore {
  const t = ratelCloudProjectSettings;
  const get = async (projectId: string): Promise<RatelCloudConsent> => {
    const [row] = await db
      .select({ on: t.simulated, turnedOnBy: t.turnedOnBy, turnedOnAt: t.turnedOnAt })
      .from(t)
      .where(eq(t.projectId, projectId));
    return row ?? { on: false, turnedOnBy: null, turnedOnAt: null };
  };
  return {
    get,
    async set(projectId, on, by, at) {
      // Turning it off keeps who turned it on last.
      const turnedOn = on ? { turnedOnBy: by, turnedOnAt: at } : {};
      await db
        .insert(t)
        .values({ projectId, simulated: on, updatedBy: by, updatedAt: at, ...turnedOn })
        .onConflictDoUpdate({
          target: t.projectId,
          set: { simulated: on, updatedBy: by, updatedAt: at, ...turnedOn },
        });
      return get(projectId);
    },
  };
}
