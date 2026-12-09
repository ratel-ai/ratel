"use client";

import type { ReactNode } from "react";
import { useOverviewLayout } from "@/components/console/home/focused/OverviewLayout";

/**
 * The Overview with the project agent: the conversation in the middle, the person's widgets in a
 * side column beside it, the way a chat app keeps its context in view. In edit mode the widgets
 * take the whole page again, so they are arranged on the grid they are saved on.
 */
export function OverviewSplit({
  conversation,
  side,
}: {
  conversation: ReactNode;
  side: ReactNode;
}) {
  const { editing } = useOverviewLayout();
  if (editing) return <div className="flex flex-col gap-8 px-6 py-6 lg:px-8">{side}</div>;
  return (
    // On a wide screen the page is as tall as the window and each column scrolls on its own.
    <div className="flex flex-1 flex-col lg:min-h-0 lg:flex-row" data-overview-split>
      <div className="flex min-w-0 flex-1 flex-col px-6 pt-8 lg:overflow-y-auto lg:px-10">
        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col">{conversation}</div>
      </div>
      <aside
        aria-label="The project at a glance"
        data-overview-side
        className="flex shrink-0 flex-col gap-4 border-line px-6 py-5 max-lg:border-t lg:w-[26rem] lg:overflow-y-auto lg:border-l"
      >
        {side}
      </aside>
    </div>
  );
}
