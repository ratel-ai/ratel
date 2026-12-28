/**
 * The sessions a check reads (RC-2063): the first `perSide` with the issue and the first `perSide`
 * without it, in the candidates' order. Each read is a few ClickHouse round trips, and a check can
 * read up to 80 sessions, so the reads run `concurrency` at a time: one after the other, they made
 * a check wait about a second. The groups keep the candidates' order, so the sessions picked are
 * the ones a read one at a time picks. A group can read up to `concurrency - 1` sessions more.
 */

export interface PickOptions {
  perSide: number;
  concurrency: number;
}

/** Read the candidates a group at a time until both sides are full. A null read has no side. */
export async function pickCheckSessions<T extends { hasIssue: boolean }>(
  candidates: readonly string[],
  read: (sessionId: string) => Promise<T | null>,
  { perSide, concurrency }: PickOptions,
): Promise<{ withIssue: T[]; without: T[] }> {
  const withIssue: T[] = [];
  const without: T[] = [];
  const full = () => withIssue.length >= perSide && without.length >= perSide;
  for (let at = 0; at < candidates.length && !full(); at += concurrency) {
    const group = await Promise.all(candidates.slice(at, at + concurrency).map(read));
    for (const session of group) {
      if (!session) continue;
      const side = session.hasIssue ? withIssue : without;
      if (side.length < perSide) side.push(session);
    }
  }
  return { withIssue, without };
}
