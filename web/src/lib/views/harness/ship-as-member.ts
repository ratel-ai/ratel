import { z } from "zod";
import { type ShipDeps, type ShipResult, shipHarnessCandidate, withdrawPlaybook } from "./ship";
import type { StartAsMemberDeps } from "./start-as-member";
import { markLive, takeBack } from "./way-back";

/**
 * "Approve and ship", "Withdraw", "I put it live" and "Put the version before back" of the Harness
 * page, as `approve_harness_candidate`, `withdraw_harness_playbook`, `mark_harness_live` and
 * `take_back_harness_text` over MCP.
 */

const shipSchema = z.object({ projectId: z.uuid(), candidateId: z.uuid() });

export type ShipCandidateInput = z.input<typeof shipSchema>;
export type ShipCandidateAnswer =
  | { ok: true; version: number | null }
  | { ok: false; message: string };

export type ShipAsMemberDeps = Pick<StartAsMemberDeps, "findScope" | "isRestricted"> & {
  ship: () => ShipDeps;
};

export function shipCandidateAsMember(
  raw: unknown,
  deps: ShipAsMemberDeps,
): Promise<ShipCandidateAnswer> {
  return changeAsMember(raw, deps, "approve a candidate", shipHarnessCandidate);
}

export function withdrawPlaybookAsMember(
  raw: unknown,
  deps: ShipAsMemberDeps,
): Promise<ShipCandidateAnswer> {
  return changeAsMember(raw, deps, "withdraw a playbook", withdrawPlaybook);
}

export function markLiveAsMember(
  raw: unknown,
  deps: ShipAsMemberDeps,
): Promise<ShipCandidateAnswer> {
  return changeAsMember(raw, deps, "say that a text is live", async (input, ship) => {
    const marked = await markLive(input, ship);
    return marked.ok ? { ok: true, shipment: marked.live } : marked;
  });
}

export function takeBackAsMember(
  raw: unknown,
  deps: ShipAsMemberDeps,
): Promise<ShipCandidateAnswer> {
  return changeAsMember(raw, deps, "put a version back", async (input, ship) => {
    const back = await takeBack(input, ship);
    return back.ok ? { ok: true, shipment: { version: back.version } } : back;
  });
}

type Change = (
  input: { projectId: string; candidateId: string; actor: string },
  deps: ShipDeps,
) => Promise<
  { ok: true; shipment: { version: number | null } } | Extract<ShipResult, { ok: false }>
>;

async function changeAsMember(
  raw: unknown,
  deps: ShipAsMemberDeps,
  what: string,
  change: Change,
): Promise<ShipCandidateAnswer> {
  const input = shipSchema.safeParse(raw);
  if (!input.success) return { ok: false, message: "This candidate does not exist." };
  const scope = await deps.findScope(input.data.projectId);
  if (!scope) return { ok: false, message: "There is no such project." };
  if (await deps.isRestricted()) {
    return { ok: false, message: `A support session cannot ${what}.` };
  }
  const changed = await change(
    { projectId: scope.projectId, candidateId: input.data.candidateId, actor: scope.userId },
    deps.ship(),
  );
  return changed.ok
    ? { ok: true, version: changed.shipment.version }
    : { ok: false, message: changed.message };
}
