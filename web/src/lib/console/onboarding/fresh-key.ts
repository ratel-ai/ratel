/**
 * The key `createProjectAction` just made, kept in the browser tab's memory from the welcome
 * card to the traces card, which shows it. Nothing stores it: a reload loses it. Never kept on the server,
 * where one module serves every request.
 */

export type FreshKey = { apiKey: string; keyRevealable: boolean };

export function createFreshKeys(inBrowser: () => boolean) {
  const keys = new Map<string, FreshKey>();
  const listeners = new Set<() => void>();
  return {
    keep(projectId: string, key: FreshKey): void {
      if (!inBrowser()) return;
      keys.set(projectId, key);
      for (const listener of listeners) listener();
    },
    read(projectId: string): FreshKey | undefined {
      return keys.get(projectId);
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const freshKeys = createFreshKeys(() => typeof window !== "undefined");
