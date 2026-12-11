import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { formatDuration, formatRelativeTime } from "@/lib/synthesis/traces/v2/format";

/** One failed call of a tool, as the agent page's tools table opens it. */
export type FailedCallItem = {
  spanId: string;
  at: string;
  durationMs: number;
  errorType: string | null;
  message: string | null;
  input: string | null;
  output: string | null;
  /** The trace, with this call's step selected. */
  href: string;
};

/**
 * The newest failed calls of one tool: what went wrong, what the tool was given and what it
 * answered, each with a link to its step in the trace, where the full span is.
 */
export function ToolFailures({
  tool,
  calls,
  errors,
  now,
}: {
  tool: string;
  calls: readonly FailedCallItem[];
  /** All the tool's errors in the window, to say how many are shown. */
  errors: number;
  now: string;
}) {
  return (
    <div className="flex flex-col gap-3 px-3 py-3" data-tool-failures={tool}>
      <p className="text-xs text-fg-subtle">
        {calls.length < errors
          ? `The newest ${calls.length} of ${errors} failed calls`
          : `${calls.length === 1 ? "The failed call" : `All ${calls.length} failed calls`}`}
        , newest first. Open a step to see the whole span in its trace.
      </p>
      <ul className="flex flex-col gap-3">
        {calls.map((call) => (
          <FailedCall key={call.spanId} call={call} now={now} />
        ))}
      </ul>
    </div>
  );
}

function FailedCall({ call, now }: { call: FailedCallItem; now: string }) {
  const captured = call.input !== null || call.output !== null;
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-md border border-line bg-app p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className="font-mono text-danger">{call.errorType ?? "error"}</span>
        <span className="text-fg-subtle tabular-nums">
          {formatRelativeTime(call.at, now)} · {formatDuration(call.durationMs)}
        </span>
        <Link
          href={call.href}
          className="ml-auto inline-flex items-center gap-1 rounded-sm text-info outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
        >
          Open step in trace
          <ArrowRight aria-hidden className="size-3" />
        </Link>
      </div>
      {call.message ? (
        <p className="text-ui break-words text-fg">
          <span className="text-fg-subtle">Error: </span>
          {call.message}
        </p>
      ) : null}
      {captured ? (
        <div className="grid min-w-0 gap-2 md:grid-cols-2">
          <Payload label="Input" text={call.input} />
          <Payload label="Output" text={call.output} />
        </div>
      ) : (
        <p className="text-xs text-fg-subtle">
          This call recorded no input or output (gen_ai.tool.call.arguments and result). The trace
          step shows every attribute it did record.
        </p>
      )}
    </li>
  );
}

function Payload({ label, text }: { label: string; text: string | null }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-fg-subtle">{label}</span>
      {text === null ? (
        <span className="text-xs text-fg-subtle">Not recorded</span>
      ) : (
        <pre className="max-h-48 overflow-auto rounded-sm bg-raised p-2 font-mono text-xs break-all whitespace-pre-wrap text-fg">
          {pretty(text)}
        </pre>
      )}
    </div>
  );
}

/** JSON indented when it parses (it may be cut short, then it stays as it came). */
function pretty(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
