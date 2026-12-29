import { z } from "zod";
import { type ShipDeps, type ShipResult, shipHarnessCandidate, withdrawPlaybook } from "./ship";
import type { StartAsMemberDeps } from "./start-as-member";

/**
 * "Approve and ship" and "Withdraw" of the Harness page, as `approve_harness_candidate` and
 * `withdraw_harness_playbook` over MCP.
 */

const shipSchema = z.object({ projectId: z.uuid(), candidateId: z.uuid() });

export type ShipCandidateInput = z.input<typeof shipSchema>;
export type ShipCandidateAnswer = { ok: true; version: number } | { ok: false; message: string };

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

type Change = (
  input: { projectId: string; candidateId: string; actor: string },
  deps: ShipDeps,
) => Promise<{ ok: true; shipment: { version: number } } | Extract<ShipResult, { ok: false }>>;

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
