import { Skeleton } from "@ratel/design-system/states";

const ROWS = ["first", "second", "third", "fourth"] as const;

/** The Agent feedback page's body while it loads: the table of tools, then the reports. */
export function AgentFeedbackSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-8">
      <div className="flex flex-col gap-3">
        <Skeleton className="h-4 w-16" />
        {ROWS.map((row) => (
          <Skeleton key={row} className="h-9 w-full" />
        ))}
      </div>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-4 w-20" />
        {ROWS.map((row) => (
          <Skeleton key={row} className="h-24 w-full" />
        ))}
      </div>
    </div>
  );
}
