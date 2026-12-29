/**
 * Whether the first run arrived while this tab listened, so the next card turns from night to
 * sunrise once. Kept in the tab's memory only: a reload shows the sunrise at once.
 */
const arrived = new Set<string>();

export const justArrived = {
  mark(projectId: string): void {
    arrived.add(projectId);
  },
  /** True one time. */
  take(projectId: string): boolean {
    return arrived.delete(projectId);
  },
};
