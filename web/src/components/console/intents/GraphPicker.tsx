"use client";

import { Pending } from "@ratel/design-system/pending";
import { Select } from "@ratel/design-system/select";
import { usePathname, useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";
import type { GraphChoice } from "@/lib/views/intents/map/labels";

/**
 * Which graph the page reads, when a project has more than one: the one Cloud
 * builds from every runtime, Cloud's per-runtime ones, and any a runtime
 * uploaded. The choice lives in the URL (`?graph=`); the default carries none.
 * The graph picked shows at once, and the page's body dims while it loads.
 */
export function GraphPicker({
  choices,
  value,
  defaultKey,
}: {
  choices: readonly GraphChoice[];
  value: string;
  defaultKey: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const [shown, show] = useOptimistic(value);
  if (choices.length < 2) return null;
  return (
    <>
      <Pending when={pending} reach="body" />
      <Select
        aria-label="Graph"
        options={choices.map((choice) => ({ value: choice.graphKey, label: choice.label }))}
        value={shown}
        onValueChange={(next) => {
          startTransition(() => {
            show(next);
            router.push(
              next === defaultKey ? pathname : `${pathname}?graph=${encodeURIComponent(next)}`,
            );
          });
        }}
        className="min-w-44"
      />
    </>
  );
}
