import { PENDING_ATTRIBUTES, type PendingReach } from "./pending-reach";

/**
 * Marks a load in progress for the `DIM_FOR_*` classes in `pending-reach.ts`. Render it next to
 * the control that started the load, with that control's `isPending` from `useTransition`.
 */
export function Pending({ when, reach }: { when: boolean; reach: PendingReach }) {
  return when ? <span hidden {...{ [PENDING_ATTRIBUTES[reach]]: "" }} /> : null;
}
