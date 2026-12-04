import { useEffect, useState } from "react";

/**
 * A value the page streams, without holding what is drawn around it: `initial` until the first
 * one lands, then the latest that landed (a new read keeps the last one until it lands). A value
 * that is not a promise is used as it is.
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
