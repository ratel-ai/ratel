import type { CodeAgentPrompt, CodeAgentTool } from "./facts";
import type { Language } from "./frameworks";

/**
 * How a detection meets the rows it found before. An agent is the same agent while its folder,
 * language and agent key stay (`""` for an agent found by its folder); a field the customer fixed (`manual`) is never overwritten; an agent no longer
 * found is kept as `missing`, with its fixes, until a detection finds it again.
 */

/** The fields a detection writes, and the customer can fix. */
export type CodeAgentFields = {
  name: string;
  entryPoint: string;
  framework: string;
  model: string | null;
  prompts: CodeAgentPrompt[];
  tools: CodeAgentTool[];
  dockerfilePath: string | null;
  configPath: string | null;
};

export const EDITABLE_FIELDS = [
  "name",
  "entryPoint",
  "framework",
  "model",
  "prompts",
  "tools",
  "dockerfilePath",
  "configPath",
] as const satisfies readonly (keyof CodeAgentFields)[];

/** The values the customer fixed, by field. */
export type ManualFields = Partial<CodeAgentFields>;

/**
 * `detected`: the static rules and the model found it. `static`: only the static rules did (no
 * model, or the model failed). `missing`: the last detection did not find it.
 */
export type CodeAgentStatus = "detected" | "static" | "missing";

export type StoredAgent = {
  id: string;
  folder: string;
  language: Language;
  /** `""` or absent: found by its folder. */
  agentKey?: string;
  manual: ManualFields;
};

export type DetectedAgent = {
  folder: string;
  language: Language;
  /** The agent key its code sets; `""` or absent for an agent found by its folder. */
  agentKey?: string;
  fields: CodeAgentFields;
  status: Exclude<CodeAgentStatus, "missing">;
};

export type AgentWrite = DetectedAgent & { manual: ManualFields };

/** The rows to write after a detection, and the ids of the stored agents it did not find. */
export function planDetection(
  stored: readonly StoredAgent[],
  detected: readonly DetectedAgent[],
): { save: AgentWrite[]; missing: string[] } {
  const found = new Set(detected.map(keyOf));
  const manualOf = new Map(stored.map((agent) => [keyOf(agent), agent.manual]));
  return {
    save: detected.map((agent) => {
      const manual = manualOf.get(keyOf(agent)) ?? {};
      return { ...agent, manual, fields: withManual(agent.fields, manual) };
    }),
    missing: stored.filter((agent) => !found.has(keyOf(agent))).map((agent) => agent.id),
  };
}

/** The detected fields with each fixed field in place of what was detected. */
export function withManual(fields: CodeAgentFields, manual: ManualFields): CodeAgentFields {
  const out = { ...fields };
  for (const field of EDITABLE_FIELDS) {
    if (field in manual) Object.assign(out, { [field]: manual[field] });
  }
  return out;
}

function keyOf(agent: { folder: string; language: Language; agentKey?: string }): string {
  return JSON.stringify([agent.language, agent.folder, agent.agentKey ?? ""]);
}
