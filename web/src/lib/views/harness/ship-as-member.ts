import { z } from "zod";
import { type ShipDeps, shipHarnessCandidate } from "./ship";
import type { StartAsMemberDeps } from "./start-as-member";

/** "Approve and ship" of the Harness page, as `approve_harness_candidate` over MCP. */

const shipSchema = z.object({ projectId: z.uuid(), candidateId: z.uuid() });

export type ShipCandidateInput = z.input<typeof shipSchema>;
export type ShipCandidateAnswer = { ok: true; version: number } | { ok: false; message: string };

export type ShipAsMemberDeps = Pick<StartAsMemberDeps, "findScope" | "isRestricted"> & {
  ship: () => ShipDeps;
};

export async function shipCandidateAsMember(
  raw: unknown,
  deps: ShipAsMemberDeps,
): Promise<ShipCandidateAnswer> {
  const input = shipSchema.safeParse(raw);
  if (!input.success) return { ok: false, message: "This candidate does not exist." };
  const scope = await deps.findScope(input.data.projectId);
  if (!scope) return { ok: false, message: "There is no such project." };
  if (await deps.isRestricted()) {
    return { ok: false, message: "A support session cannot approve a candidate." };
  }
  const shipped = await shipHarnessCandidate(
    { projectId: scope.projectId, candidateId: input.data.candidateId, actor: scope.userId },
    deps.ship(),
  );
  return shipped.ok
    ? { ok: true, version: shipped.shipment.version }
    : { ok: false, message: shipped.message };
}
