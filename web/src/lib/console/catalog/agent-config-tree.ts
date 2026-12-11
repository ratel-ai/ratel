import type { AgentConfigStatus } from "@/lib/catalog/agent-config/domain";
import type { CatalogTreeNode } from "./tree";

/**
 * The Catalog home's Prompts and Models branches (ADR-0019), beside Tools and Skills: each root
 * grouped by status the way Skills are (Published, Drafts, Archived). Item keys are
 * `prompt:<id>` and `model:<id>`, so `?item=` selects one as it does a tool or a skill.
 */

export const PROMPTS_ROOT = "root:prompt";
export const MODELS_ROOT = "root:model";

const STATUS_GROUPS: readonly { status: AgentConfigStatus; label: string }[] = [
  { status: "published", label: "Published" },
  { status: "draft", label: "Drafts" },
  { status: "archived", label: "Archived" },
];

interface Entry {
  id: string;
  name: string;
  status: AgentConfigStatus;
  description: string;
}

type PromptEntry = Entry & { text: string };
type ModelEntry = Entry & { provider: string; model: string };

function root(
  id: string,
  label: string,
  kind: "prompt" | "model",
  entries: readonly Entry[],
  searchText: (entry: Entry) => string,
): CatalogTreeNode {
  const groups: CatalogTreeNode[] = [];
  for (const { status, label: groupLabel } of STATUS_GROUPS) {
    const members = entries
      .filter((entry) => entry.status === status)
      .map(
        (entry): CatalogTreeNode => ({
          id: `${kind}:${entry.id}`,
          label: entry.name,
          kind: "item",
          count: 0,
          itemKey: `${kind}:${entry.id}`,
          searchText: searchText(entry).toLowerCase(),
        }),
      )
      .sort((a, b) => a.label.localeCompare(b.label));
    if (members.length > 0) {
      groups.push({
        id: `group:${kind}:${status}`,
        label: groupLabel,
        kind: "group",
        count: members.length,
        children: members,
      });
    }
  }
  return { id, label, kind: "root", count: entries.length, children: groups };
}

export function agentConfigRoots(
  prompts: readonly PromptEntry[],
  models: readonly ModelEntry[],
): CatalogTreeNode[] {
  return [
    root(PROMPTS_ROOT, "Prompts", "prompt", prompts, (entry) => {
      const prompt = entry as PromptEntry;
      return `${prompt.name} ${prompt.description} ${prompt.text}`;
    }),
    root(MODELS_ROOT, "Models", "model", models, (entry) => {
      const model = entry as ModelEntry;
      return `${model.name} ${model.description} ${model.provider} ${model.model}`;
    }),
  ];
}
