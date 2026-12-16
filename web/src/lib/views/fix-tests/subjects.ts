import { and, eq, inArray } from "drizzle-orm";
import { promptVersions } from "@/lib/catalog/agent-config/schema";
import type { getDb } from "@/lib/platform/db/client";
import type { PromptFixFacts } from "@/lib/views/prompt-edits/fixes";
import type { PromptTestSubject } from "./start";

/**
 * The prompt-edit fixes that a sandbox test can test now (RTL-2304), by fix id: a Catalog prompt's
 * candidate on the live base version. The baseline pins the base version's own history row, so the
 * baseline runs the exact text the change was drafted on even if the live row moves meanwhile.
 */
export async function testSubjects(
  projectId: string,
  prompts: ReadonlyMap<string, PromptFixFacts>,
  db: Pick<ReturnType<typeof getDb>, "select">,
): Promise<Map<string, PromptTestSubject>> {
  const testable = [...prompts].filter(([, facts]) => facts.testable !== null);
  if (testable.length === 0) return new Map();
  const promptIds = [...new Set(testable.map(([, facts]) => facts.testable?.promptId ?? ""))];
  const versions = await db
    .select({
      id: promptVersions.id,
      promptId: promptVersions.promptId,
      version: promptVersions.version,
    })
    .from(promptVersions)
    .where(
      and(eq(promptVersions.projectId, projectId), inArray(promptVersions.promptId, promptIds)),
    );
  const subjects = new Map<string, PromptTestSubject>();
  for (const [fixId, facts] of testable) {
    const target = facts.testable;
    if (!target) continue;
    const base = versions.find(
      (row) => row.promptId === target.promptId && row.version === target.baseVersion,
    );
    if (!base) continue;
    subjects.set(fixId, {
      fixId,
      promptName: target.promptName,
      versionKey: facts.versionKey,
      baseline: { versionId: base.id, label: target.baseLabel },
      candidate: { versionId: target.candidateId, label: target.candidateLabel },
    });
  }
  return subjects;
}
