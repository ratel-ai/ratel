import { z } from "zod";
import { changeSettings, type SettingsDeps } from "./settings";
import type { StartAsMemberDeps } from "./start-as-member";

/** The switch of each part and the monthly limit of the Harness page, as `change_harness_settings` over MCP. */

const changeSchema = z.object({
  projectId: z.uuid(),
  prompt: z.boolean().optional(),
  playbook: z.boolean().optional(),
  monthlyLimitUsd: z.number().optional(),
});

export type ChangeSettingsInput = z.input<typeof changeSchema>;
export type ChangeSettingsAnswer = { ok: true } | { ok: false; message: string };

export async function changeSettingsAsMember(
  raw: unknown,
  deps: Pick<StartAsMemberDeps, "findScope" | "isRestricted"> & { settings: () => SettingsDeps },
): Promise<ChangeSettingsAnswer> {
  const input = changeSchema.safeParse(raw);
  if (!input.success) return { ok: false, message: "Enter the limit as an amount in USD." };
  const { projectId, ...change } = input.data;
  const scope = await deps.findScope(projectId);
  if (!scope) return { ok: false, message: "There is no such project." };
  if (await deps.isRestricted()) {
    return { ok: false, message: "A support session cannot change the settings." };
  }
  const changed = await changeSettings(
    { projectId: scope.projectId, actor: scope.userId, change },
    deps.settings(),
  );
  return changed.ok ? { ok: true } : { ok: false, message: changed.message };
}
