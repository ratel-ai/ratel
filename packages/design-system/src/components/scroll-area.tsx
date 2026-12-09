import type { ReactNode } from "react";
import { cn } from "../cn";

/**
 * A row that scrolls sideways instead of wrapping (segmented options, chips), with no visible
 * scrollbar: the edges fade (`scroll-fade-x`) while there is more to scroll past them. CSS only,
 * so it adds no script to a bundle. The MCP App views compile every class the design system
 * names and have size budgets, so only the horizontal fade is named here.
 */
export function ScrollArea({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        "min-w-0 no-scrollbar overflow-x-auto overflow-y-hidden scroll-fade-x",
        className,
      )}
    >
      <div className="w-max">{children}</div>
    </div>
  );
}
