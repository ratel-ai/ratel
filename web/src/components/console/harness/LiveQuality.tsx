import { StatusDot } from "@ratel/design-system/badge";
import { Disclosure } from "@ratel/design-system/disclosure";
import { Section } from "@ratel/design-system/section";
import type { HistoryItem } from "@/lib/views/harness/history";
import type { SelfHealing } from "@/lib/views/harness/self-healing";
import { QualityChart } from "./QualityChart";

/** The items that show at once. The older ones are one click away. */
const SHOWN = 4;

/** Live quality over the last weeks, and what Ratel saw, did and why. */
export function LiveQuality({ chart, history }: Pick<SelfHealing, "chart" | "history">) {
  const isEmpty = chart?.points.length === 0;
  if (isEmpty && history.length === 0) return null;
  const older = history.slice(SHOWN);
  return (
    <Section
      title="Live quality"
      description="The share of the scored live tasks that pass all your eval rules, for each day."
    >
      <div className="grid gap-x-8 gap-y-5 lg:grid-cols-2">
        {chart === null ? (
          <p className="text-ui">
            <StatusDot
              tone="warning"
              label="The live scores could not be read. Load the page again."
            />
          </p>
        ) : isEmpty ? (
          <p className="text-ui text-fg-muted">No live task has a score yet.</p>
        ) : (
          <QualityChart chart={chart} />
        )}
        <div className="flex min-w-0 flex-col gap-2" data-history="">
          <h3 className="text-ui font-medium text-fg">What Ratel saw and did</h3>
          {history.length === 0 ? (
            <p className="text-ui text-fg-muted">Nothing yet. A normal day is not listed.</p>
          ) : (
            <Items items={history.slice(0, SHOWN)} />
          )}
          {older.length > 0 ? (
            <Disclosure title="Older" hint={String(older.length)}>
              <Items items={older} />
            </Disclosure>
          ) : null}
        </div>
      </div>
    </Section>
  );
}

function Items({ items }: { items: readonly HistoryItem[] }) {
  return (
    <ol className="flex flex-col gap-2.5">
      {items.map(({ key, at, tone, text }) => (
        <li
          key={key}
          className="grid grid-cols-[4rem_minmax(0,1fr)] gap-x-2 text-ui"
          data-tone={tone}
        >
          <time dateTime={at.toISOString()} className="text-fg-subtle tabular-nums">
            {at.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}
          </time>
          <span className={tone === "danger" ? "font-medium text-fg" : "text-fg-muted"}>
            {text}
          </span>
        </li>
      ))}
    </ol>
  );
}
