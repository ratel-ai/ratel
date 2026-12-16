import { type AgentConfigStatus, type ModelSettings, promptVariables } from "./domain";
import type { ModelConfig, Prompt, PromptVersion } from "./schema";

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

/** One version of a prompt, or a candidate (`candidate: true`, no version until it is published). */
export interface PromptVersionRecord {
  id: string;
  promptId: string;
  version: number | null;
  candidate: boolean;
  baseVersion: number | null;
  name: string;
  description: string;
  text: string;
  status: AgentConfigStatus | null;
  source: string;
  createdBy: string | null;
  createdAt: string;
  publishedAt: string | null;
}

export function serializePromptVersion(row: PromptVersion): PromptVersionRecord {
  return {
    id: row.id,
    promptId: row.promptId,
    version: row.version,
    candidate: row.version === null,
    baseVersion: row.baseVersion,
    name: row.name,
    description: row.description,
    text: row.text,
    status: (row.status as AgentConfigStatus | null) ?? null,
    source: row.source,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
  };
}
