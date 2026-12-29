import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { getPrompt } from "@/lib/catalog/agent-config/queries";
import { promptVersions } from "@/lib/catalog/agent-config/schema";
import type { UsageSubject } from "@/lib/contracts/usage-limits";
import type { HarnessMethod } from "./methods";
import { getHarnessRun, type HarnessDb, insertHarnessRun, OPEN_RUN_STATUSES } from "./queries";
import { type HarnessRunRow, harnessRuns } from "./schema";
import type { HarnessMethodId } from "./types";

/** Starts a harness run (ADR-0039): it keeps the row and queues its job, and pays for nothing yet. */

export type StartHarnessRun = {
  subject: UsageSubject;
  /** The Catalog prompt to improve. */
  promptId: string;
  methods: readonly HarnessMethodId[];
  /** The eval that scores, by name or id. Absent: the one that covers the prompt. */
  evalName?: string;
  seed?: string;
  /** An earlier run of the project: this run uses its split, so their results compare. */
  splitFrom?: string;
  startedBy: string;
};

export type StartHarnessDeps = {
  db: HarnessDb;
  enabled: (projectId: string) => Promise<boolean>;
  methods: Readonly<Record<HarnessMethodId, HarnessMethod>>;
  queue: (projectId: string, runId: string) => Promise<unknown>;
};

export type StartHarnessResult =
  | { ok: true; run: HarnessRunRow }
  | {
      ok: false;
      code: "off" | "no_method" | "not_found" | "no_split" | "already_running";
      message: string;
    };

export async function startHarnessRun(
  input: StartHarnessRun,
  deps: StartHarnessDeps,
): Promise<StartHarnessResult> {
  const { projectId, organizationId } = input.subject;
  if (!(await deps.enabled(projectId)))
    return refused("off", "Harness is not on for this project.");
  const methods = [...new Set(input.methods)];
  if (methods.length === 0) return refused("no_method", "Name a method.");
  const missing = methods.find((id) => !deps.methods[id].trainer);
  if (missing) {
    return refused("no_method", `The method ${deps.methods[missing].name} is not available yet.`);
  }
  const prompt = await getPrompt(projectId, input.promptId, deps.db);
  const [base] = prompt
    ? await deps.db
        .select()
        .from(promptVersions)
        .where(
          and(eq(promptVersions.promptId, prompt.id), eq(promptVersions.version, prompt.version)),
        )
    : [];
  if (!prompt || !base || prompt.status === "archived") {
    return refused("not_found", "There is no such prompt.");
  }
  if (input.splitFrom) {
    const earlier = await getHarnessRun(projectId, input.splitFrom, deps.db);
    if (!earlier?.split) return refused("no_split", "The earlier run has no split to use.");
  }
  const [open] = await deps.db
    .select({ id: harnessRuns.id })
    .from(harnessRuns)
    .where(
      and(
        eq(harnessRuns.projectId, projectId),
        eq(harnessRuns.promptId, prompt.id),
        inArray(harnessRuns.status, [...OPEN_RUN_STATUSES]),
      ),
    )
    .limit(1);
  if (open) return refused("already_running", "A run of this prompt goes on. Wait for its end.");
  const run = await insertHarnessRun(
    {
      projectId,
      organizationId,
      promptId: prompt.id,
      promptName: prompt.name,
      baseVersionId: base.id,
      baseVersion: prompt.version,
      baseText: base.text,
      methods,
      seed: input.seed ?? randomUUID(),
      askedEval: input.evalName ?? null,
      splitFrom: input.splitFrom ?? null,
      startedBy: input.startedBy,
    },
    deps.db,
  );
  // The drain step queues it too, so a failure here only delays the run.
  await deps.queue(projectId, run.id);
  return { ok: true, run };
}

function refused(code: Extract<StartHarnessResult, { ok: false }>["code"], message: string) {
  return { ok: false as const, code, message };
}
