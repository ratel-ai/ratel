import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPrompt } from "@/lib/catalog/agent-config/queries";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { FailedRun } from "./domain/active";
import type { PromptDraftModel } from "./ports";

/** A migrated database with one project, a published prompt and a code agent (RTL-2303 tests). */

export const ORG = "22222222-2222-4222-8222-222222222222";
export const PROJECT = "11111111-1111-4111-8111-111111111111";
export const CODE_AGENT = "66666666-6666-4666-8666-666666666666";
export const PROMPT_TEXT = "You help customers with their orders.\nBe brief.";

export type Db = ReturnType<typeof getDb>;

export async function setupPromptEdits(): Promise<{ client: PGlite; db: Db; promptId: string }> {
  const client = await createMigratedPGlite();
  await client.exec(
    `insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
     insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'P', 'p');
     insert into code_agents (id, project_id, repository_id, folder, language, agent_key, name, entry_point, framework, prompts, detected_at_sha, status)
       values ('${CODE_AGENT}', '${PROJECT}', 42, 'billing', 'python', 'billing', 'Billing', 'billing/agent.py', 'openai',
         '[{"name":"SYSTEM","text":"You bill customers.\\nNever charge twice."}]', 'abc1234def', 'detected');`,
  );
  const db = drizzle(client) as unknown as Db;
  const created = await createPrompt(
    { projectId: PROJECT, name: "support-agent", text: PROMPT_TEXT, status: "published" },
    db,
  );
  if (!created.ok) throw new Error("prompt not created");
  // The history row of version 1 is dated before the runs.
  await client.exec(
    `update prompt_versions set created_at = '2026-12-01T00:00:00Z' where prompt_id = '${created.row.id}'`,
  );
  return { client, db, promptId: created.row.id };
}

export function failedRuns(
  n: number,
  overrides: Partial<FailedRun> = {},
  prefix = "trace-",
): FailedRun[] {
  return Array.from({ length: n }, (_, i) => ({
    traceId: `${prefix}${i}`,
    at: new Date(Date.UTC(2026, 11, 10, i)),
    agentKey: "support-agent",
    prompt: null,
    matched: null,
    error: `Refund ${100 + i} was issued twice`,
    ...overrides,
  }));
}

/** A model that answers one fixed JSON reply and counts its calls. */
export function fixedModel(reply: unknown): PromptDraftModel & { calls: number } {
  const model = {
    model: "claude-sonnet-5-5",
    calls: 0,
    async complete() {
      model.calls += 1;
      return { text: JSON.stringify(reply), usage: { inputTokens: 1000, outputTokens: 200 } };
    },
  };
  return model;
}

export const GOOD_REPLY = {
  rationale: "The agent refunds again after a refund failed.",
  edits: [{ find: "Be brief.", replace: "Be brief.\nNever issue a refund twice for one order." }],
};
