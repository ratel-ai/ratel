import type { CreateProjectState } from "./actions";

/**
 * "Create project": makes the project and keeps its key in this tab for the traces card, also for a
 * person who left the page. The card opens the project (`WelcomeCard`).
 */
export async function submitProject(
  data: FormData,
  deps: {
    create(data: FormData): Promise<CreateProjectState>;
    keep(projectId: string, key: { apiKey: string; keyRevealable: boolean }): void;
  },
): Promise<CreateProjectState> {
  const state = await deps.create(data).catch(() => ({
    ok: false as const,
    error: "The network failed. Try again.",
  }));
  if (state?.ok) {
    deps.keep(state.id, { apiKey: state.apiKey, keyRevealable: state.keyRevealable });
  }
  return state;
}
