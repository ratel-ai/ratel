/**
 * Tasks › By steps (ADR-0020), behind `runSteps`: the Tasks page with `?view=steps`, and the open
 * step sequence as `&seq=<n>`.
 */

/** Tasks, by tools (today's tasks) or by steps (every step type the traces show). */
export type TasksViewMode = "tools" | "steps";

export function tasksHref(projectId: string, view: TasksViewMode = "tools"): string {
  return view === "steps"
    ? `/project/${projectId}/tasks?view=steps`
    : `/project/${projectId}/tasks`;
}

/** Tasks › By steps with one sequence open: its index among the common sequences. */
export function sequenceHref(projectId: string, index: number): string {
  const base = tasksHref(projectId, "steps");
  return index > 0 ? `${base}&seq=${index}` : base;
}

/** The view from `?view=`: `steps` only when the switch is on, else tools. */
export function parseTasksView(value: unknown, stepsOn: boolean): TasksViewMode {
  const raw = Array.isArray(value) ? value[0] : value;
  return stepsOn && raw === "steps" ? "steps" : "tools";
}

/** The open sequence from `?seq=`: a whole number below `count`, else the first. */
export function parseSequenceIndex(value: unknown, count: number): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const n = typeof raw === "string" && /^\d{1,3}$/.test(raw) ? Number(raw) : 0;
  return n < count ? n : 0;
}
