import type { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { promptFixFacts } from "@/lib/views/prompt-edits/fixes";
import type { FixTestRow } from "./schema";
import { type FixTestDeps, startFixTest } from "./start";
import { testSubjects } from "./subjects";

/**
 * "Test the fix" (RTL-2304): one action for the fix's panel and the MCP tool `test_fix`. It starts
 * the fix's sandbox test now, or again after a refusal, on the named eval or the one that covers
 * the prompt. A test of the same fix and key that runs is returned as it is: a second click starts
 * nothing. One that ended or was refused starts again. The test never publishes and never approves.
 */

export type TestFixInput = {
  projectId: string;
  organizationId: string;
  fixId: string;
  evalName?: string;
  /** Who asked: a person, a key or the Project Agent. */
  actor: string;
};

export type TestFixResult =
  | { ok: true; test: FixTestRow; created: boolean }
  | { ok: false; error: "not_found" | "not_testable" | "sandboxes_off"; message: string };

export type TestFixDeps = FixTestDeps & {
  /** After a start: the fix's stage and request follow the test (`reconcile_fix_requests`). */
  afterStart(projectId: string): Promise<void>;
  now(): Date;
};

const logger = getLogger("fix-tests/actions");

export async function testFixNow(input: TestFixInput, deps: TestFixDeps): Promise<TestFixResult> {
  const { projectId } = input;
  const prompts = await promptFixFacts(projectId, deps.now(), deps.db as ReturnType<typeof getDb>);
  if (!prompts.has(input.fixId)) {
    return { ok: false, error: "not_found", message: "There is no open prompt edit with this id." };
  }
  const subject = (await testSubjects(projectId, prompts, deps.db)).get(input.fixId);
  if (!subject) {
    return {
      ok: false,
      error: "not_testable",
      message:
        "This fix cannot be tested in a sandbox now: only a Catalog prompt's proposed version, on the live base version, before it is published.",
    };
  }
  if (!(await deps.experiments.sandboxes.enabled(projectId))) {
    return { ok: false, error: "sandboxes_off", message: "Sandboxes are not on for this project." };
  }
  const started = await startFixTest(
    {
      subject: { projectId, organizationId: input.organizationId },
      fix: subject,
      ...(input.evalName ? { evalName: input.evalName } : {}),
      startedBy: input.actor,
      retry: true,
    },
    deps,
  );
  try {
    await deps.afterStart(projectId);
  } catch (err) {
    logger.error({ err, project_id: projectId }, "fix_test_after_start_failed");
  }
  return { ok: true, test: started.row, created: started.created };
}
