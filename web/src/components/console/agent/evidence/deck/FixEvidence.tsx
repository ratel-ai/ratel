"use client";

import { cn } from "@ratel/design-system/cn";
import { Skeleton } from "@ratel/design-system/states";
import {
  type CSSProperties,
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { chartModel, cursorAfter } from "@/lib/views/dashboards/chart-model";
import {
  type FixCardCellState,
  type FixCardVisual,
  type FixEvalResult,
  type FixLiveMetric,
  liveShown,
} from "@/lib/views/fix-requests/card-visual";
import type { CardEvidenceData, EvidenceExample } from "@/lib/views/home/card-evidence";
import { usePointAt } from "../../CardPointer";
import { Hero, LABEL, LINE_TEXT, Swell, TEXT } from "./frame";
import { TimeChart } from "./TimeChart";

/**
 * The evidence of a fix: the lines that change, one ask with its answer now and with the fix, and
 * the cases of the test by name. A fix with no test shows the runs that fail now in their place.
 */

type Change = Extract<CardEvidenceData, { kind: "fix" }>;

/** Four columns of five rows; the last place counts the rest. */
const PLACES = 20;
const COLUMNS = 4;
/** The least height of a row, in px: a lower place shows fewer rows, and counts more. */
const ROW = 22;
/** The width of `@min-[540px]/evidence`. */
const WIDE = 540;

const CASE: Record<FixCardCellState, { dot: string; words: string; label: string }> = {
  regressed: {
    dot: "border-2 border-danger",
    words: "font-medium text-danger",
    label: "regressed",
  },
  fixed: {
    dot: "bg-accent ring-[1.5px] ring-accent-mark",
    words: "font-medium text-fg",
    label: "fixed",
  },
  pass: { dot: "bg-accent/60", words: "text-fg-subtle", label: "passes before and after" },
  fail: {
    dot: "border border-fg/60",
    words: "text-fg-subtle",
    label: "fails before and after",
  },
  invalid: {
    dot: "border border-dashed border-fg/60",
    words: "text-fg-subtle",
    label: "gave no valid result",
  },
};

export function FixEvidence({
  change,
  reading,
  fix,
}: {
  /** Null while it is read, and when the read failed. */
  change: Change | null;
  reading: boolean;
  fix: FixCardVisual | undefined | null;
}) {
  const test = fix?.eval ?? null;
  const live = fix ? liveShown(fix) : null;
  const example = change?.example?.withheld ? null : change?.example;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-7 @min-[540px]/evidence:justify-between @min-[540px]/evidence:gap-5">
      {change ? (
        <>
          <Lines change={change} />
          {example ? <Example example={example} /> : null}
        </>
      ) : reading ? (
        <ReadingFix />
      ) : (
        <p className={cn("text-fg-subtle", TEXT)}>
          The change cannot be read now. The fix page has it.
        </p>
      )}
      {fix ? (
        <div
          className={cn(
            "flex min-h-0 flex-col",
            // The chart of the live runs takes the room that is left; the cases have their rows.
            !test && live?.points ? "flex-1" : test?.cells.length ? "shrink" : "shrink-0",
          )}
          data-fix-card-face={fix.stage.code}
        >
          <Swell className="mb-4.5" />
          {test ? (
            <Test
              test={test}
              withheld={change?.example?.withheld ?? false}
              // With no ask over them, the cases have more air.
              airy={change !== null && !example}
            />
          ) : (
            <NotTested live={live} />
          )}
          <Attention fix={fix} />
        </div>
      ) : null}
    </div>
  );
}

/** The lines that go and come, between the line before them and the line after them. */
function Lines({ change: { excerpt, changes, more } }: { change: Change }) {
  return (
    <div className="shrink-0">
      {excerpt ? (
        <ol aria-label="Changed lines" className={LINE_TEXT}>
          {excerpt.map((line, index) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, in the text's order.
              key={index}
              className={cn(
                "relative pl-7 [overflow-wrap:anywhere]",
                line.type === "same" &&
                  "line-clamp-1 text-fg-subtle [@container_stage_(height<540px)]:hidden",
                // Room for the lines around the change only when the change is short.
                line.type === "same" && excerpt.length > 4 && "hidden",
                line.type === "add" && "font-medium text-pretty text-fg",
                line.type === "del" && "text-fg-subtle",
              )}
            >
              {line.type === "same" ? null : (
                <>
                  <Sign type={line.type} />
                  <span className="sr-only">{line.type === "add" ? "Added: " : "Removed: "}</span>
                </>
              )}
              <span
                className={cn(
                  line.type !== "same" && "line-clamp-2",
                  excerpt.length > 4 && "line-clamp-1",
                  line.type === "del" && "line-through decoration-fg-subtle/70",
                )}
                title={line.text}
              >
                {line.text}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <ul className={cn("flex flex-col gap-2 text-fg", LINE_TEXT)}>
          {changes.map((text) => (
            <li key={text} className="line-clamp-3 text-pretty">
              {text}
            </li>
          ))}
        </ul>
      )}
      {more > 0 ? (
        <p className={cn("mt-1 text-ui text-fg-subtle", excerpt && "pl-7")}>
          and {more} more{" "}
          {excerpt ? (more === 1 ? "line" : "lines") : more === 1 ? "step" : "steps"}
        </p>
      ) : null}
    </div>
  );
}

/** A plus or a minus in the margin, drawn as two bars. */
function Sign({ type }: { type: "add" | "del" }) {
  const bar = "absolute rounded-[1px]";
  return (
    <span aria-hidden className="absolute top-[6.5px] left-0 size-[15px]">
      <span
        className={cn(
          bar,
          "top-1.5 left-0 h-[3px] w-full",
          type === "add" ? "bg-accent-mark" : "bg-mark",
        )}
      />
      {type === "add" ? (
        <span className={cn(bar, "top-0 left-1.5 h-full w-[3px] bg-accent-mark")} />
      ) : null}
    </span>
  );
}

/** One ask of the test, with the answer that the agent gives now and the one with the fix. */
function Example({ example }: { example: EvidenceExample }) {
  const { input, current, candidate, change } = example;
  const passes = change === "fixed";
  return (
    <div className="shrink-0">
      {input ? (
        <p className="line-clamp-2 text-base leading-6 font-medium tracking-[-0.018em] text-balance text-fg [overflow-wrap:anywhere] [@container_stage_(height<540px)]:line-clamp-1">
          “{input}”
        </p>
      ) : null}
      <dl className="mt-3 grid gap-x-8 gap-y-4 @min-[540px]/evidence:grid-cols-2">
        <Answer label="Now" text={current} passes={!passes} />
        <Answer label="With the fix" text={candidate} passes={passes} after />
      </dl>
    </div>
  );
}

function Answer({
  label,
  text,
  passes,
  after = false,
}: {
  label: string;
  text: string | null;
  passes: boolean;
  after?: boolean;
}) {
  return (
    <div className="min-w-0">
      <dt className={cn("flex items-center gap-2", LABEL)}>
        <span
          aria-hidden
          className={cn("size-2.5 rounded-full", passes ? "bg-accent" : "border border-fg/60")}
        />
        {label}
        <span className="sr-only">, {passes ? "passes" : "does not pass"}</span>
      </dt>
      <dd
        className={cn(
          "mt-1.5 line-clamp-3 text-pretty [overflow-wrap:anywhere] [@container_stage_(height<540px)]:line-clamp-2",
          TEXT,
          after ? "text-fg" : "text-fg-subtle",
        )}
      >
        {text ?? "No answer."}
      </dd>
    </div>
  );
}

function Test({ test, withheld, airy }: { test: FixEvalResult; withheld: boolean; airy: boolean }) {
  const { total, fixed, regressed, before, after, cells, caption } = test;
  return (
    <>
      <p className="flex shrink-0 flex-wrap justify-between gap-x-4 text-ui" title={caption}>
        <span className={LABEL}>
          {total} {total === 1 ? "case" : "cases"}, replayed with the fix
        </span>
        {fixed === null ? null : (
          <span className="font-semibold text-fg tabular-nums">
            {fixed} fixed, {regressed ?? 0} regressed
          </span>
        )}
      </p>
      {withheld ? (
        <p className="shrink-0 text-ui text-fg-subtle">
          Their asks and answers come from runs whose text this project keeps private.
        </p>
      ) : null}
      {cells.length > 0 ? (
        <Cases cells={cells} total={total} airy={airy} />
      ) : (
        <dl className="mt-4 flex flex-col gap-3">
          {[
            { label: "Now", passed: before },
            { label: "With the fix", passed: after },
          ].map(({ label, passed }) => (
            <div key={label} className="grid grid-cols-[6rem_1fr_auto] items-center gap-4 text-ui">
              <dt className="text-fg-muted">{label}</dt>
              <dd aria-hidden className="h-2.5 overflow-clip rounded-full bg-mark-track">
                <span
                  className={cn(
                    "block h-full rounded-full",
                    label === "Now" ? "bg-mark" : "bg-accent",
                  )}
                  style={{ width: `${total > 0 ? (passed / total) * 100 : 0}%` }}
                />
              </dd>
              <dd className="font-medium text-fg tabular-nums">
                {passed} of {total} pass
              </dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

/**
 * Each case by name, what the fix changed first. The one under the mouse, or that the arrows read,
 * stands out here and on the picture of the card.
 */
function Cases({ cells, total, airy }: Pick<FixEvalResult, "cells" | "total"> & { airy: boolean }) {
  const list = useRef<HTMLDivElement>(null);
  const [places, setPlaces] = useState(PLACES);
  const [hover, setHover] = useState<number | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const id = useId();
  const pointAt = usePointAt();
  const rows = Math.ceil(Math.min(total, PLACES) / COLUMNS);
  useLayoutEffect(() => {
    const box = list.current;
    if (!box) return;
    // Its height is the one of all its rows, or less in a low place. It never follows from `places`.
    const measure = () =>
      setPlaces(
        box.clientWidth < WIDE
          ? PLACES
          : Math.min(PLACES, Math.max(1, Math.floor((box.clientHeight + 1) / ROW)) * COLUMNS),
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  const shown = cells.slice(0, total > places ? places - 1 : places);
  const rest = total - shown.length;
  const active = hover ?? cursor;
  useEffect(() => {
    pointAt(active === null ? null : { case: active });
  }, [active, pointAt]);
  useEffect(() => () => pointAt(null), [pointAt]);
  const onKeyDown = (event: KeyboardEvent) => {
    // From the first case, not from the last one.
    const next =
      cursor === null && event.key === "ArrowRight"
        ? 0
        : cursorAfter(event.key, cursor, shown.length - 1);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    setCursor(next);
  };
  return (
    <div
      ref={list}
      role="listbox"
      tabIndex={0}
      aria-readonly
      aria-label="Each case"
      aria-activedescendant={cursor === null ? undefined : `${id}-${cursor}`}
      onKeyDown={onKeyDown}
      onBlur={() => setCursor(null)}
      onPointerLeave={() => setHover(null)}
      data-fix-card-eval
      style={{ "--rows": rows } as CSSProperties}
      className={cn(
        "mt-2.5 grid min-h-0 auto-rows-[minmax(26px,1fr)] grid-cols-[repeat(2,minmax(0,auto))] justify-between gap-x-4 rounded-md text-ui outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-4 focus-visible:ring-offset-app",
        "@min-[540px]/evidence:h-[calc(var(--rows)*var(--row))] @min-[540px]/evidence:shrink @min-[540px]/evidence:auto-rows-fr @min-[540px]/evidence:grid-cols-[repeat(4,minmax(0,auto))]",
        airy ? "[--row:clamp(22px,7cqh,42px)]" : "[--row:clamp(22px,5.4cqh,36px)]",
      )}
    >
      {shown.map((cell, index) => (
        <div
          // Cases have no id here, and two can have one name: the order is `card-visual.ts`'s.
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list per render.
          key={index}
          id={`${id}-${index}`}
          role="option"
          tabIndex={-1}
          aria-selected={cursor === index}
          onPointerEnter={() => setHover(index)}
          title={`${cell.name}: ${CASE[cell.state].label}`}
          data-cell={cell.state}
          className={cn(
            "flex min-w-0 items-center gap-2 transition-opacity duration-150",
            CASE[cell.state].words,
            active !== null && active !== index && "opacity-45",
            active === index && "text-fg",
          )}
        >
          <span
            aria-hidden
            className={cn("ml-px size-2.25 shrink-0 rounded-full", CASE[cell.state].dot)}
          />
          <span className="truncate">{cell.name}</span>
          <span className="sr-only">: {CASE[cell.state].label}</span>
        </div>
      ))}
      {rest > 0 ? (
        <p role="presentation" className="flex items-center text-fg-subtle tabular-nums">
          and {rest} more
        </p>
      ) : null}
    </div>
  );
}

/** A fix with no test: the runs that fail now, day by day. */
function NotTested({ live }: { live: FixLiveMetric | null }) {
  const [now] = useState(() => new Date());
  if (!live) return <p className={LABEL}>No test of this fix yet</p>;
  if (!live.points) {
    return (
      <p className={cn("text-fg-muted", TEXT)}>
        {live.label}: <span className="font-medium text-fg">{live.display}</span>
      </p>
    );
  }
  const values = live.points.map(({ value }) => value);
  const result = {
    kind: "metric" as const,
    bucket: "day" as const,
    buckets: live.points.map(({ day }) => `${day}T00:00:00.000Z`),
    series: [{ groups: [], total: null, samples: 1, values }],
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <Hero figure={live.display} what={live.label} detail="In the last 7 days. No test yet" />
      <TimeChart
        model={chartModel(result, "count", "count", "line")}
        result={result}
        unit="count"
        label={live.label}
        now={now}
        className="h-50 min-h-30 @min-[540px]/evidence:h-auto @min-[540px]/evidence:flex-1"
      />
    </div>
  );
}

/** What still needs a person, in one line each. */
function Attention({ fix }: { fix: FixCardVisual }) {
  const all = fix.stage.tone === "ready" ? [] : fix.attention;
  return all.slice(0, 2).map((text, index) => (
    <p
      key={text}
      className="mt-3 flex shrink-0 items-center gap-2 text-ui text-fg-muted"
      data-fix-card-attention
    >
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
      <span className="min-w-0 truncate" title={text}>
        {text}
      </span>
      {index === 1 && all.length > 2 ? (
        <span className="shrink-0 text-fg-subtle">and {all.length - 2} more</span>
      ) : null}
    </p>
  ));
}

/** The places of three lines, the ask and its two answers. */
function ReadingFix() {
  return (
    <>
      <div className="flex flex-col gap-3 py-1.5">
        <Skeleton className="h-4 w-3/5" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-1/2" />
      </div>
      <div>
        <Skeleton className="h-5 w-3/4" />
        <div className="mt-4 grid grid-cols-2 gap-8">
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
        </div>
      </div>
    </>
  );
}
