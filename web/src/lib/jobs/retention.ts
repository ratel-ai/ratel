import { eq } from "drizzle-orm";
import { type Config, getConfig } from "@/config";
import { composition, OSS_EDITION } from "@/lib/composition/ports";
import { getDb } from "@/lib/platform/db/client";
import { installDefaults } from "./schema";

/**
 * Data retention (D11, RTL-1081): whether the drain deletes spans and logs past their days, and how
 * many days. `DATA_RETENTION_ENABLED` decides when set. Unset, in the open-source edition, the
 * install decides: its migration recorded `on` for a database with no project yet and `off` for one
 * upgraded with data, so an upgrade never starts deleting what the operator did not ask to delete.
 * Every other edition is off unless the setting is on, as before.
 */

/** The days of spans kept with `OTEL_SPAN_RETENTION_DAYS` unset. */
export const DEFAULT_SPAN_RETENTION_DAYS = { openSource: 90, other: 30 } as const;

/** The install default's key in `install_defaults`. */
export const DATA_RETENTION_KEY = "data_retention";

export type RetentionDecision = {
  enabled: boolean;
  /**
   * `setting`: `DATA_RETENTION_ENABLED`. `new-install`: on, as a new open-source install is.
   * `upgraded-install`: off, since this install had data before the default. `edition`: off, the
   * default outside the open-source edition. `unknown`: off, the install default could not be read.
   */
  why: "setting" | "new-install" | "upgraded-install" | "edition" | "unknown";
};

/** The days of spans kept: `OTEL_SPAN_RETENTION_DAYS`, else the edition's default. */
export function spanRetentionDays(
  config: Pick<Config, "otel"> = getConfig(),
  edition: string = composition.edition,
): number {
  return config.otel.spanRetentionDays ?? defaultSpanRetentionDays(edition);
}

/** The days of spans kept with `OTEL_SPAN_RETENTION_DAYS` unset: 90 in the open-source edition, else 30. */
export function defaultSpanRetentionDays(edition: string = composition.edition): number {
  return edition === OSS_EDITION
    ? DEFAULT_SPAN_RETENTION_DAYS.openSource
    : DEFAULT_SPAN_RETENTION_DAYS.other;
}

/** The decision from the setting, the install's recorded default and the edition. Pure. */
export function decideRetention(
  setting: boolean | undefined,
  installDefault: string | undefined,
  edition: string,
): RetentionDecision {
  if (setting !== undefined) return { enabled: setting, why: "setting" };
  if (edition !== OSS_EDITION) return { enabled: false, why: "edition" };
  if (installDefault === "on") return { enabled: true, why: "new-install" };
  if (installDefault === "off") return { enabled: false, why: "upgraded-install" };
  return { enabled: false, why: "unknown" };
}

export type RetentionDeps = {
  config: Pick<Config, "jobs">;
  edition: string;
  readInstallDefault: (key: string) => Promise<string | undefined>;
};

/** This install's decision. A failed read of the install default is off. */
export async function dataRetention(deps: Partial<RetentionDeps> = {}): Promise<RetentionDecision> {
  const config = deps.config ?? getConfig();
  const edition = deps.edition ?? composition.edition;
  const setting = config.jobs.dataRetention;
  if (setting !== undefined || edition !== OSS_EDITION)
    return decideRetention(setting, undefined, edition);
  const read = deps.readInstallDefault ?? readInstallDefault;
  const installDefault = await read(DATA_RETENTION_KEY).catch(() => undefined);
  return decideRetention(undefined, installDefault, edition);
}

/** One install default, as its migration recorded it. */
export async function readInstallDefault(key: string): Promise<string | undefined> {
  const [row] = await getDb()
    .select({ value: installDefaults.value })
    .from(installDefaults)
    .where(eq(installDefaults.key, key));
  return row?.value;
}
