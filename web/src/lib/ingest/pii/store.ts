import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { piiRedactionSettings } from "@/lib/ingest/pii/schema";
import { type PiiSettings, settingsOfRow } from "@/lib/ingest/pii/settings";
import { getDb } from "@/lib/platform/db/client";

export type PiiDb = Pick<ReturnType<typeof getDb>, "select" | "insert">;

/** A project's choice with the salt of its hashed tokens. The salt stays on the server. */
export interface StoredPiiSettings extends PiiSettings {
  salt: string;
}

/** The project's row, or null when it never chose: nothing is redacted. */
export async function loadPiiSettings(
  projectId: string,
  db: Pick<PiiDb, "select"> = getDb(),
): Promise<StoredPiiSettings | null> {
  const [row] = await db
    .select({
      enabled: piiRedactionSettings.enabled,
      preset: piiRedactionSettings.preset,
      overrides: piiRedactionSettings.overrides,
      maskStyle: piiRedactionSettings.maskStyle,
      customRules: piiRedactionSettings.customRules,
      salt: piiRedactionSettings.hashSalt,
    })
    .from(piiRedactionSettings)
    .where(eq(piiRedactionSettings.projectId, projectId));
  return row ? { ...settingsOfRow(row), salt: row.salt } : null;
}

/** Telemetry received from now on is redacted this way. The salt is made once and then kept. */
export async function savePiiSettings(
  projectId: string,
  settings: PiiSettings,
  updatedBy: string | null,
  db: Pick<PiiDb, "insert"> = getDb(),
): Promise<void> {
  const { enabled, preset, overrides, maskStyle, rules: customRules } = settings;
  await db
    .insert(piiRedactionSettings)
    .values({
      projectId,
      enabled,
      preset,
      overrides,
      maskStyle,
      customRules,
      hashSalt: randomUUID().replace(/-/g, ""),
      updatedBy,
    })
    .onConflictDoUpdate({
      target: piiRedactionSettings.projectId,
      set: {
        enabled,
        preset,
        overrides,
        maskStyle,
        customRules,
        updatedBy,
        updatedAt: sql`now()`,
      },
    });
}
