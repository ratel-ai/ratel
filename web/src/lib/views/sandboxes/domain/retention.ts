/** A ready version, as the retention rule reads it. */
export type ReadyVersion = {
  id: string;
  projectId: string;
  name: string;
  createdAt: Date;
  /** A run by name never takes it (`by-name.ts`). */
  onlyById?: boolean;
};

/**
 * The ready versions whose snapshots go. Each sandbox (a project and a name) keeps the snapshots
 * of its newest `keep` versions. A held version (a pinned eval baseline, a running eval
 * experiment, an active run or a live VM) also keeps its snapshot, and it does not take a place of
 * the newest `keep`. The version that a run by name takes always stays, so many pull requests never
 * leave a sandbox with no version to run.
 */
export function versionsToRetire(
  versions: readonly ReadyVersion[],
  keep: number,
  held: ReadonlySet<string>,
): ReadyVersion[] {
  const bySandbox = new Map<string, ReadyVersion[]>();
  for (const version of versions) {
    const key = JSON.stringify([version.projectId, version.name]);
    bySandbox.set(key, [...(bySandbox.get(key) ?? []), version]);
  }
  return [...bySandbox.values()].flatMap((own) => {
    const newestFirst = own.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const byName = newestFirst.find(({ onlyById }) => !onlyById);
    return newestFirst.slice(keep).filter((version) => version !== byName && !held.has(version.id));
  });
}
