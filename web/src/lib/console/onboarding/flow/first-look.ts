import { LOW_CONFIDENCE_FLOOR } from "@/lib/readings/trace-signals/view";

/**
 * The first look, as the traces step tells it once the first trace is in: how far the project is
 * from its first reading. With the onboarding flow on, a new project's first reading starts at
 * the low-confidence floor (`readings/trace-signals/signals/first-look.ts`); this says where it
 * stands, so the wait has an end the person can see.
 */

/** The closed turns the first look needs. */
export const FIRST_LOOK_TURNS = LOW_CONFIDENCE_FLOOR;

export type FirstLook =
  /** Still under the floor: `turns` closed so far. */
  | { kind: "counting"; turns: number; floor: number }
  /** The turns are there; the reading is queued or running. */
  | { kind: "reading" }
  /** A reading that read the floor's turns exists: Agent health shows it. */
  | { kind: "ready" };

export type FirstLookFacts = {
  /** Closed turns of the project. */
  closedTurns: number;
  /** The newest reading; null when none was made. */
  latestRun: { status: string; turnsScanned: number } | null;
  floor?: number;
};

export function firstLook({
  closedTurns,
  latestRun,
  floor = FIRST_LOOK_TURNS,
}: FirstLookFacts): FirstLook {
  if (latestRun?.status === "completed" && latestRun.turnsScanned >= floor)
    return { kind: "ready" };
  const turns = Math.max(0, closedTurns);
  return turns >= floor ? { kind: "reading" } : { kind: "counting", turns, floor };
}

/** The one line under the first trace. */
export function firstLookLine(look: FirstLook): string {
  switch (look.kind) {
    case "ready":
      return "My first reading of your agent is ready.";
    case "reading":
      return "I have enough runs: I am making my first reading of your agent.";
    case "counting":
      return look.turns === 0
        ? `My first reading comes at ${look.floor} finished runs. I count a run once the next one starts, or after a quiet half hour.`
        : `My first reading comes at ${look.floor} finished runs: ${look.turns} of ${look.floor} so far.`;
  }
}

export type FirstLookDeps = {
  closedTurns(projectId: string, from: Date, to: Date): Promise<number>;
  latestRun(projectId: string): Promise<{ status: string; turnsScanned: number } | null>;
  now(): Date;
};

/** The runs of the last thirty days count: the window every first reading covers. */
const LOOKBACK_MS = 30 * 86_400_000;

const defaultDeps: FirstLookDeps = {
  closedTurns: async (projectId, from, to) => {
    const { countClosedTurns } = await import("@/lib/ledger/closed-turns");
    return countClosedTurns(projectId, from, to);
  },
  latestRun: async (projectId) => {
    const { latestSignalRun } = await import("@/lib/readings/trace-signals/signals/queries");
    return latestSignalRun(projectId);
  },
  now: () => new Date(),
};

/** Where the project stands on its way to the first look. */
export async function readFirstLook(
  projectId: string,
  deps: FirstLookDeps = defaultDeps,
): Promise<FirstLook> {
  const now = deps.now();
  const [closedTurns, latestRun] = await Promise.all([
    deps.closedTurns(projectId, new Date(now.getTime() - LOOKBACK_MS), now),
    deps.latestRun(projectId),
  ]);
  return firstLook({ closedTurns, latestRun });
}
