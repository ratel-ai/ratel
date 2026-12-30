import { z } from "zod";
import { startMeasurement } from "./measure";
import { type StartHarnessDeps, startHarnessRun } from "./start";

/** "Improve the prompt" and "Improve the playbook" of the Harness page, as `start_harness_run` over MCP. */

const startSchema = z.object({
  projectId: z.uuid(),
  /** What the person improves. */
  part: z.enum(["prompt", "playbook"]),
  /** Null: the prompt is only in the code of the agent. */
  promptId: z.uuid().nullable(),
});

export type StartHarnessInput = z.input<typeof startSchema>;
export type StartHarnessAnswer = { ok: true; runId: string } | { ok: false; message: string };

export type StartAsMemberDeps = {
  /** The project, when the session belongs to it. */
  findScope: (
    projectId: string,
  ) => Promise<{ projectId: string; organizationId: string; userId: string } | null>;
  /** A support session reads and changes nothing. */
  isRestricted: () => Promise<boolean>;
  start: () => StartHarnessDeps;
};

const measureSchema = z.object({ projectId: z.uuid() });
export type MeasureInput = z.input<typeof measureSchema>;

/** "Measure what each part adds" of the Harness page, as `measure_harness_parts` over MCP. */
export async function measurePartsAsMember(
  raw: unknown,
  deps: StartAsMemberDeps,
): Promise<StartHarnessAnswer> {
  const input = measureSchema.safeParse(raw);
  const scope = input.success ? await deps.findScope(input.data.projectId) : null;
  if (!scope) return { ok: false, message: "There is no such project." };
  if (await deps.isRestricted()) {
    return { ok: false, message: "A support session cannot start a measurement." };
  }
  const { projectId, organizationId, userId } = scope;
  const started = await startMeasurement(
    { subject: { projectId, organizationId }, startedBy: userId },
    deps.start(),
  );
  return started.ok ? { ok: true, runId: started.run.id } : { ok: false, message: started.message };
}

export async function startHarnessRunAsMember(
  raw: unknown,
  deps: StartAsMemberDeps,
): Promise<StartHarnessAnswer> {
  const input = startSchema.safeParse(raw);
  if (!input.success) {
    return { ok: false, message: input.error.issues[0]?.message ?? "Check the form." };
  }
  const { projectId, part, promptId } = input.data;
  const scope = await deps.findScope(projectId);
  if (!scope) return { ok: false, message: "There is no such project." };
  if (await deps.isRestricted()) {
    return { ok: false, message: "A support session cannot start a run." };
  }
  const started = await startHarnessRun(
    {
      subject: { projectId: scope.projectId, organizationId: scope.organizationId },
      part,
      ...(promptId ? { promptId } : {}),
      startedBy: scope.userId,
    },
    deps.start(),
  );
  return started.ok ? { ok: true, runId: started.run.id } : { ok: false, message: started.message };
}
