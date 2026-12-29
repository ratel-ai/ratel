import { createHash } from "node:crypto";
import { z } from "zod";
import { type AgentConfigKind, type ModelSettings, promptVariables } from "./domain";

/**
 * The `GET /v1/agent-config` body (ADR-0019): a project's published prompts and models under one
 * strong ETag. `name` doubles as the stable wire `id`, as with skills; the stored UUID never
 * crosses the wire. `version` is the row's own counter, which every edit, publish and archive
 * bumps, so a turn can say which version it ran with.
 */

export interface WirePrompt {
  id: string;
  name: string;
  description: string;
  text: string;
  /** The `{{name}}` variables of `text`, in the order they first appear. */
  variables: string[];
  version: number;
}

export interface WireModel {
  id: string;
  name: string;
  description: string;
  provider: string;
  model: string;
  settings: ModelSettings;
  version: number;
}

/**
 * The approved playbook of the project (ADR-0039): `text` is a Markdown section that the agent
 * appends to its system prompt.
 */
export interface WirePlaybook {
  version: number;
  text: string;
}

export interface AgentConfigResponse {
  configVersion: string;
  prompts: WirePrompt[];
  models: WireModel[];
  /** Absent: a person approved no playbook. */
  playbook?: WirePlaybook;
}

const wirePrompt = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  text: z.string(),
  variables: z.array(z.string()),
  version: z.number().int().min(1),
});

const wireModel = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  provider: z.string().min(1),
  model: z.string().min(1),
  settings: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])),
  version: z.number().int().min(1),
});

/** What an SDK may rely on in the body. Unknown fields are allowed: the contract grows additively. */
export const agentConfigResponseSchema = z.object({
  configVersion: z.string().regex(/^[0-9a-f]{64}$/),
  prompts: z.array(wirePrompt),
  models: z.array(wireModel),
  playbook: z.object({ version: z.number().int().min(1), text: z.string().min(1) }).optional(),
});

export function toWirePrompt(row: {
  name: string;
  description: string;
  text: string;
  version: number;
}): WirePrompt {
  return {
    id: row.name,
    name: row.name,
    description: row.description,
    text: row.text,
    variables: promptVariables(row.text),
    version: row.version,
  };
}

export function toWireModel(row: {
  name: string;
  description: string;
  provider: string;
  model: string;
  settings: ModelSettings;
  version: number;
}): WireModel {
  return {
    id: row.name,
    name: row.name,
    description: row.description,
    provider: row.provider,
    model: row.model,
    settings: row.settings,
    version: row.version,
  };
}

/** One published row as the config version sees it: its kind, its stored id and its counter. */
export interface Revision {
  kind: AgentConfigKind | "playbook";
  id: string;
  version: number;
}

/** The hash of no revisions: the config version of a project with nothing published. */
export const EMPTY_CONFIG_VERSION = createHash("sha256").update("", "utf8").digest("hex");

/**
 * The config version and its strong ETag, from the published revisions only. Every change to
 * what is served bumps a row's counter or changes the set, so the pull can answer 304 without
 * reading a prompt's text. A bump that changed nothing costs a client one full read, never a
 * stale one.
 */
export function configVersionOf(revisions: readonly Revision[]): { hex: string; etag: string } {
  const lines = revisions.map((r) => `${r.kind}:${r.id}:${r.version}`).sort(byteCompare);
  const hex = createHash("sha256").update(lines.join("\n"), "utf8").digest("hex");
  return { hex, etag: `"${hex}"` };
}

function byteCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}
