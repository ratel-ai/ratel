import Link from "next/link";
import { CopyChangeButton } from "@/components/console/fixes/CopyChangeButton";
import { formatRelativeTime, formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { ExampleView, FixView, OpenView } from "@/lib/views/health/hallucinations/page-links";

/** Fixes shown before "Show more". */
const SHOWN = 5;

const SUMMARY = "w-fit cursor-pointer text-xs text-fg-muted hover:text-fg";

/**
 * What to change for the hallucinations whose cause the traces prove: the
 * issue, the change, the proof, the prompt that makes it, and the conversations
 * behind it, which are also its test. Then the ones with no fix yet, and why.
 */
export function FixList({
  fixes,
  open,
  read,
  now,
}: {
  fixes: readonly FixView[];
  open: readonly OpenView[];
  /** Whether the traces the fixes rest on could be read. */
  read: boolean;
  now: string;
}) {
  if (!read)
    return (
      <p className="text-sm text-fg-muted" data-hallucination-fixes-unread="">
        Couldn&apos;t read the traces behind these. Reload the page to try again.
      </p>
    );
  const more = fixes.slice(SHOWN);
  const without = open.reduce((sum, row) => sum + row.occurrences, 0);
  return (
    <div className="border-t border-line">
      <ul>
        {fixes.slice(0, SHOWN).map((fix) => (
          <Fix key={fix.id} fix={fix} now={now} />
        ))}
      </ul>
      {more.length > 0 ? (
        <details className="border-b border-line">
          <summary className={`${SUMMARY} py-3`}>{`Show ${more.length} more`}</summary>
          <ul className="border-t border-line">
            {more.map((fix) => (
              <Fix key={fix.id} fix={fix} now={now} />
            ))}
          </ul>
        </details>
      ) : null}
      {without > 0 ? (
        <details data-hallucination-open="" open={fixes.length === 0}>
          <summary className={`${SUMMARY} py-3`}>
            {`${without} without a fix yet: the traces don't prove a cause`}
          </summary>
          <ul className="flex flex-col gap-3 pb-3">
            {open.map((row) => (
              <li key={row.id} className="flex flex-col gap-0.5 text-xs text-fg-subtle">
                <span className="wrap-anywhere text-fg">
                  {`${row.label}, on ${row.toolName} (${row.occurrences})`}
                </span>
                <span className="flex flex-wrap gap-x-2">
                  {row.why}
                  {row.examples.map((example) => (
                    <When key={example.turnId} example={example} now={now} />
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/** When it happened, as the link that opens its turn in the Panel. */
function When({ example, now }: { example: ExampleView; now: string }) {
  return (
    <Link
      href={example.panelHref}
      scroll={false}
      title={formatTimestamp(example.occurredAt)}
      className="text-fg-muted underline underline-offset-2 hover:text-fg"
    >
      {formatRelativeTime(example.occurredAt, now)}
    </Link>
  );
}

function Fix({ fix, now }: { fix: FixView; now: string }) {
  return (
    <li
      className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b border-line py-4"
      data-hallucination-fix={fix.type}
    >
      <div className="flex min-w-0 flex-1 basis-80 flex-col gap-1.5">
        <h3 className="text-sm font-semibold wrap-anywhere text-fg">{fix.title}</h3>
        <p className="text-sm wrap-anywhere text-fg">{fix.fix}</p>
        <p className="text-xs wrap-anywhere text-fg-muted">{fix.proof}</p>
        <details>
          <summary className={SUMMARY}>Evidence and test</summary>
          <div className="flex flex-col gap-3 pt-3 text-xs">
            <p className="text-fg">{fix.test}</p>
            <ol className="flex flex-col gap-3">
              {fix.cases.map((one) => (
                <li key={one.turnId} className="border-l-2 border-line pl-3">
                  <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-1">
                    {one.ask ? (
                      <>
                        <dt className="text-fg-subtle">Request</dt>
                        <dd className="wrap-anywhere text-fg">{one.ask}</dd>
                      </>
                    ) : null}
                    <dt className="text-fg-subtle">Happened</dt>
                    <dd className="wrap-anywhere text-fg">{one.got}</dd>
                    <dt className="text-fg-subtle">Should be</dt>
                    <dd className="wrap-anywhere text-fg">{one.want}</dd>
                    <dt className="text-fg-subtle">Trace</dt>
                    <dd>
                      <When example={one} now={now} />
                    </dd>
                  </dl>
                </li>
              ))}
            </ol>
          </div>
        </details>
      </div>
      <CopyChangeButton text={fix.prompt} label="Copy prompt" variant="secondary" />
    </li>
  );
}
