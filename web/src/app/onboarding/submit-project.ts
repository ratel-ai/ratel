import type { CreateProjectState } from "./actions";

/**
 * "Create project": makes the project, keeps its key in this tab for the traces card, and opens it.
 * One press opens it one time, and only for a person who is still on the page.
 */
export async function submitProject(
  data: FormData,
  deps: {
    create(data: FormData): Promise<CreateProjectState>;
    keep(projectId: string, key: { apiKey: string; keyRevealable: boolean }): void;
    isHere(): boolean;
    open(projectId: string): void;
  },
): Promise<CreateProjectState> {
  const state = await deps.create(data).catch(() => ({
    ok: false as const,
    error: "The network failed. Try again.",
  }));
  if (state?.ok) {
    deps.keep(state.id, { apiKey: state.apiKey, keyRevealable: state.keyRevealable });
    if (deps.isHere()) deps.open(state.id);
  }
  return state;
}
