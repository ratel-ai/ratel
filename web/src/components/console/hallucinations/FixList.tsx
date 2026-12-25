import Link from "next/link";
import { CopyChangeButton } from "@/components/console/fixes/CopyChangeButton";
import { formatRelativeTime, formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import { FIX_MIN_SESSIONS } from "@/lib/views/health/hallucinations/fixes";
import type { FixView } from "@/lib/views/health/hallucinations/page-links";

/** Fixes shown before "Show more". */
const SHOWN = 5;

/**
 * What to change for the hallucinations that repeat on one tool: the issue,
 * how often it happened, the change, the prompt that makes it, and the calls
 * that show it, each opening in the Panel.
 */
export function FixList({ fixes, now }: { fixes: readonly FixView[]; now: string }) {
  if (fixes.length === 0)
    return (
      <p className="text-sm text-fg-muted" data-hallucination-no-fix="">
        {`No fix to suggest here. One shows when the same tool or input issue repeats on one tool in at least ${FIX_MIN_SESSIONS} conversations.`}
      </p>
    );
  const more = fixes.slice(SHOWN);
  return (
    <div className="border-t border-line">
      <ul>
        {fixes.slice(0, SHOWN).map((fix) => (
          <Fix key={fix.id} fix={fix} now={now} />
        ))}
      </ul>
      {more.length > 0 ? (
        <details>
          <summary className="cursor-pointer py-3 text-ui text-fg-muted hover:text-fg">
            {`Show ${more.length} more`}
          </summary>
          <ul className="border-t border-line">
            {more.map((fix) => (
              <Fix key={fix.id} fix={fix} now={now} />
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function Fix({ fix, now }: { fix: FixView; now: string }) {
  return (
    <li
      className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b border-line py-4"
      data-hallucination-fix={fix.kind}
    >
      <div className="flex min-w-0 flex-1 basis-80 flex-col gap-1.5">
        <h3 className="text-sm font-semibold wrap-anywhere text-fg">{fix.title}</h3>
        <p className="text-sm wrap-anywhere text-fg">{fix.fix}</p>
        {fix.note ? <p className="text-xs text-fg-muted">{fix.note}</p> : null}
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-fg-subtle">
          <span className="tabular-nums">{fix.count}</span>
          <span className="flex flex-wrap gap-x-2">
            Examples:
            {fix.examples.map((example) => (
              <Link
                key={example.turnId}
                href={example.panelHref}
                scroll={false}
                title={formatTimestamp(example.occurredAt)}
                className="text-fg-muted underline underline-offset-2 hover:text-fg"
              >
                {formatRelativeTime(example.occurredAt, now)}
              </Link>
            ))}
          </span>
        </p>
      </div>
      <CopyChangeButton text={fix.prompt} label="Copy prompt" variant="secondary" />
    </li>
  );
}
