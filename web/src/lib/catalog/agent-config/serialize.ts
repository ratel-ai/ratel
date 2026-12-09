import { type AgentConfigStatus, type ModelSettings, promptVariables } from "./domain";
import type { ModelConfig, Prompt } from "./schema";

/**
 * A prompt or a model as the console and the MCP operations read it: JSON-safe, with ISO dates,
 * the stored id (the console edits by it) and the lifecycle. The SDK reads the wire shape instead
 * (`wire.ts`), which carries no status and no stored id.
 */

interface RecordBase {
  id: string;
  name: string;
  description: string;
  status: AgentConfigStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
}

export interface PromptRecord extends RecordBase {
  text: string;
  variables: string[];
}

export interface ModelRecord extends RecordBase {
  provider: string;
  model: string;
  settings: ModelSettings;
}

function base(row: Prompt | ModelConfig): RecordBase {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    status: row.status as AgentConfigStatus,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
  };
}

export function serializePrompt(row: Prompt): PromptRecord {
  return { ...base(row), text: row.text, variables: promptVariables(row.text) };
}

export function serializeModel(row: ModelConfig): ModelRecord {
  return { ...base(row), provider: row.provider, model: row.model, settings: row.settings };
}
