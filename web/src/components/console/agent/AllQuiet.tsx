import type { ReactNode } from "react";
import { BadgerStrip } from "@/components/console/badgers/BadgerStrip";

/** The place of the pile when no card waits: one row, with the sleeping badger. */
export function AllQuiet({ children }: { children?: ReactNode }) {
  return (
    <div
      className="surface-split flex flex-wrap items-center gap-x-5 gap-y-3 overflow-clip pr-5"
      data-all-quiet=""
    >
      <BadgerStrip pose="sleeping" className="h-24 w-36 shrink-0" />
      <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5 py-3 max-sm:pr-0">
        <p className="text-base font-semibold text-fg">All quiet</p>
        <p className="text-ui text-pretty text-fg-muted">
          Nothing needs you. I will bring you a card when that changes.
        </p>
      </div>
      {children ? (
        <div className="flex items-center max-sm:pb-4 max-sm:pl-5">{children}</div>
      ) : null}
    </div>
  );
}
