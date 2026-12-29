import type { ReactNode } from "react";
import { BadgerStrip } from "@/components/console/badgers/BadgerStrip";

/** The place of the pile when no card waits: one row, with the sleeping badger. */
export function AllQuiet({ children }: { children?: ReactNode }) {
  return (
    <div
      className="surface-split flex items-stretch overflow-clip max-sm:flex-col"
      data-all-quiet=""
    >
      <BadgerStrip pose="sleeping" className="h-24 shrink-0 sm:w-36" />
      <div className="flex min-w-0 flex-1 items-center gap-4 px-5 py-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-base font-semibold text-fg">All quiet</p>
          <p className="text-ui text-pretty text-fg-muted">
            Nothing needs you. I will bring you a card when that changes.
          </p>
        </div>
        {children}
      </div>
    </div>
  );
}
