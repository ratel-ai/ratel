import type { CandidateKind } from "./types";

/** The two parts of the agent that a run can train, in the order of the page. Pure. */
export const PARTS = ["prompt", "playbook"] as const satisfies readonly CandidateKind[];

export function isPart(value: string): value is CandidateKind {
  return (PARTS as readonly string[]).includes(value);
}

export const PART_TITLES: Record<CandidateKind, string> = {
  prompt: "System prompt",
  playbook: "Playbook",
};
