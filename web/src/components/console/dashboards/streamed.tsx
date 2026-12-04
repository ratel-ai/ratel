"use client";

import { Skeleton } from "@ratel/design-system/states";
import { type ReactNode, Suspense, use, useEffect, useState } from "react";
import type { WidgetResult } from "@/lib/views/dashboards/types";

/** A widget's numbers as the page streams them: there already, or on their way. */
export type StreamedResult = WidgetResult | null | Promise<WidgetResult | null>;

/**
 * Draws a widget with its numbers. Numbers on their way get a Suspense boundary of their own, with
 * the widget's skeleton, so each widget fills when its read ends and a slow one holds no other.
 */
export function WithResult({
  result,
  title,
  children,
}: {
  result: StreamedResult;
  /** The widget's name, for a screen reader while it loads. */
  title: string;
  children: (result: WidgetResult | null) => ReactNode;
}) {
  if (!isPromise(result)) return children(result);
  return (
    <Suspense fallback={<WidgetSkeleton title={title} />}>
      <Resolved result={result}>{children}</Resolved>
    </Suspense>
  );
}

function Resolved({
  result,
  children,
}: {
  result: Promise<WidgetResult | null>;
  children: (result: WidgetResult | null) => ReactNode;
}) {
  return children(use(result));
}

/** A widget's body while its numbers load. */
export function WidgetSkeleton({ title }: { title: string }) {
  return (
    <div role="status" className="h-full min-h-32 p-4" data-widget-skeleton="">
      <span className="sr-only">Loading {title}</span>
      <Skeleton className="size-full min-h-24" />
    </div>
  );
}

/**
 * A value the page streams, without holding what is drawn around it: `initial` until the first
 * one lands, then the latest that landed (a new read keeps the last one until it lands).
 */
export function useSettled<T>(value: T | Promise<T>, initial: T): T {
  const [settled, setSettled] = useState<{ value: T } | null>(null);
  useEffect(() => {
    if (!isPromise(value)) return;
    let live = true;
    value.then(
      (landed) => {
        if (live) setSettled({ value: landed });
      },
      // A read that failed keeps what is drawn.
      () => {},
    );
    return () => {
      live = false;
    };
  }, [value]);
  if (!isPromise(value)) return value;
  return settled ? settled.value : initial;
}

export function isPromise<T>(value: T | Promise<T>): value is Promise<T> {
  return typeof (value as { then?: unknown } | null)?.then === "function";
}
