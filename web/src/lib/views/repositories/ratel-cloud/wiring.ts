import { getConfig } from "@/config";
import { composition } from "@/lib/composition/ports";
import { getDb } from "@/lib/platform/db/client";
import { ratelCloudClient } from "@/lib/platform/ratel-cloud/client";
import { createDrizzleBuildStore } from "../builder/adapters/drizzle";
import {
  createDrizzleConsentStore,
  type RatelCloudSimulatedSetting,
  type SetRatelCloudSimulatedResult,
  setRatelCloudSimulated,
  settingView,
} from "./consent";
import { packRepository } from "./pack";
import { type RatelCloudServices, ratelCloudServices } from "./services";

/** What the console and MCP show of the project's setting and Ratel Cloud's services. */
export type RatelCloudSimulatedView = {
  /** `none`: no key (only `Your image`); `consent`: the setting is off; `on`: it is on. */
  state: RatelCloudServices["state"];
  setting: RatelCloudSimulatedSetting;
  /** Whether Ratel Cloud builds and simulates for the project now; false unless `on`. */
  builds: boolean;
  simulate: boolean;
  message: string;
};

/** Ratel Cloud's builder and simulator model for the project, on the real config and database. */
export function ratelCloudServicesFor(projectId: string): Promise<RatelCloudServices> {
  const config = getConfig();
  const client = ratelCloudClient(config.ratelCloud);
  return ratelCloudServices(projectId, {
    composition: config.app.composition === "cloud" ? "cloud" : "oss",
    editionBuilder: composition.sandboxBuilder !== undefined,
    client,
    // Read only with a key: without one the gate stops before the setting, and the database.
    consent: {
      get: (id) => createDrizzleConsentStore(getDb()).get(id),
      set: (id, on, by, at) => createDrizzleConsentStore(getDb()).set(id, on, by, at),
    },
    packRepository,
    // The core still wants a build while it is in its builder phase.
    wanted: async (buildId) => {
      const build = await createDrizzleBuildStore(getDb()).get(buildId);
      return build?.state === "building" && build.phase === "builder";
    },
  });
}

/** The project's setting and what Ratel Cloud serves it (wizard, settings, MCP). */
export async function loadRatelCloudSimulated(projectId: string): Promise<RatelCloudSimulatedView> {
  const services = await ratelCloudServicesFor(projectId);
  const consent =
    services.state === "none"
      ? { on: false, turnedOnBy: null, turnedOnAt: null }
      : await createDrizzleConsentStore(getDb()).get(projectId);
  return {
    state: services.state,
    setting: settingView(consent),
    builds: services.builder !== null,
    simulate: services.simulator !== null,
    message: services.message,
  };
}

/** Turns the project's setting on or off, for `by` (a person or an MCP caller). */
export function setRatelCloudSimulatedFor(input: {
  projectId: string;
  on: boolean;
  by: string;
}): Promise<SetRatelCloudSimulatedResult> {
  const config = getConfig();
  return setRatelCloudSimulated(input, {
    consent: createDrizzleConsentStore(getDb()),
    keySet: () => Boolean(config.ratelCloud.apiKey),
    composition: config.app.composition === "cloud" ? "cloud" : "oss",
    now: () => new Date(),
  });
}
