import type { ContentKind } from "@/lib/readings/trace-signals/project-profile";
import { loadAlertBaseline } from "./alert-baseline";
import type { ScorerFacts } from "./scorer-starters";

export type ScorerFactDeps = {
  /** What content the project's traces hold (ADR-0020); null when it is not known yet. */
  content(projectId: string): Promise<ContentKind | null>;
  p95(projectId: string): Promise<number | null>;
};

const defaultFactDeps: ScorerFactDeps = {
  content: async (projectId) => {
    const { projectProfileFor } = await import("@/lib/readings/trace-signals/profile-store");
    return (await projectProfileFor(projectId))?.content ?? null;
  },
  p95: async (projectId) =>
    (await loadAlertBaseline(projectId, undefined, undefined, ["latency"])).p95Ms,
};

/** The facts, each read on its own: one that fails reads as no content, or no p95. */
export async function loadScorerFacts(
  projectId: string,
  deps: ScorerFactDeps = defaultFactDeps,
): Promise<ScorerFacts> {
  const [content, p95Ms] = await Promise.all([
    deps.content(projectId).catch(() => null),
    deps.p95(projectId).catch(() => null),
  ]);
  return { content: content === "text" || content === "partial", p95Ms };
}
