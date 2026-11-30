import { cn } from "@ratel/design-system/cn";
import { formatSpanStatus, traceStatusCode } from "@/lib/synthesis/traces/format";

export function TraceStatusBadge({
  statusCode,
  errorCount = 0,
}: {
  statusCode: number;
  errorCount?: number;
}) {
  const status = traceStatusCode(statusCode, errorCount);

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide",
        status === 2
          ? "border-accent-mark/35 bg-accent-mark/10 text-accent-mark"
          : status === 1
            ? "border-success/25 bg-success/10 text-success"
            : "border-forest-300 bg-forest/45 text-cream-dim",
      )}
    >
      <span
        className={cn(
          "size-1.5 rounded-full",
          status === 2 ? "bg-accent-mark" : status === 1 ? "bg-success" : "bg-warm-muted",
        )}
        aria-hidden
      />
      {formatSpanStatus(status)}
    </span>
  );
}
