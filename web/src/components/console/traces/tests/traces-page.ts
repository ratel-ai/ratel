import { Page } from "@ratel/design-system/page-header";
import { createElement, type ReactElement, type ReactNode } from "react";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { ConsoleLocationProvider } from "@/components/console/shell/console-location";
import { TraceNavigationProvider } from "@/components/console/traces/navigation";
import { TracesHeaderActions, TracesTabs } from "@/components/console/traces/TracesHeader";
import {
  TRACES_HEADER_CLASS,
  TRACES_TITLE,
  type TracesTab,
} from "@/components/console/traces/TracesSkeletons";
import type { TraceTimeWindow } from "@/lib/synthesis/traces/v2/time-range";

/**
 * A Traces tab as its `page.tsx` draws it once its reads end, for a view test: the Traces header
 * (the title, the time range picker and Explore, the tabs), then the tab's view, under the shell's
 * address. Wrap it in the router's contexts.
 */
export function tracesPage({
  projectId,
  pathname,
  search,
  tab,
  timeWindow,
  view,
}: {
  projectId: string;
  pathname: string;
  search: string;
  tab: TracesTab;
  timeWindow: TraceTimeWindow;
  view: ReactNode;
}): ReactElement {
  return underShell(
    { pathname, projectId, search },
    createElement(
      Page,
      null,
      createElement(
        TraceNavigationProvider,
        null,
        createElement(ConsoleHeader, {
          title: TRACES_TITLE,
          className: TRACES_HEADER_CLASS,
          tabs: createElement(TracesTabs, { tab }),
          actions: createElement(TracesHeaderActions, {
            timeWindow,
            exploreHref: `/project/${projectId}/explore`,
          }),
        }),
        view,
      ),
    ),
  );
}

/** A tree under the address the console shell knows (`console-location`). */
export function underShell(
  location: { pathname: string; projectId?: string; search?: string },
  child: ReactNode,
): ReactElement {
  const Location = ConsoleLocationProvider as (
    props: Omit<Parameters<typeof ConsoleLocationProvider>[0], "children" | "projectId"> & {
      projectId?: string;
      children?: ReactNode;
    },
  ) => ReactNode;
  return createElement(Location, location, child);
}
