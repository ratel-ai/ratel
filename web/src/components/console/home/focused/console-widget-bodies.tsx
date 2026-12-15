import type { ReactNode } from "react";
import {
  type PeekHref,
  type WidgetData,
  widgetBodies,
  widgetBody,
} from "@/components/console/home/focused/widget-bodies";
import { IsoMap } from "@/components/console/topology/iso/IsoMap";
import type { FocusedOverviewData } from "@/lib/views/home/focused-load";
import type { OverviewWidgetId } from "@/lib/views/overview-layout/domain/layout";

/**
 * The widget bodies of the console's Overview: those of `widget-bodies.tsx`, with the isometric
 * map where `isometricMap` is on. Apart, so that an MCP App view, which draws the flat map, does
 * not bundle the isometric one.
 */

export function consoleWidgetBodies(
  data: FocusedOverviewData,
  linked: boolean,
  peekHref?: PeekHref,
): Record<OverviewWidgetId, ReactNode> {
  return {
    ...widgetBodies(data, linked, peekHref),
    topology: consoleWidgetBody("topology", data, linked, peekHref),
  };
}

export function consoleWidgetBody(
  id: OverviewWidgetId,
  data: WidgetData,
  linked: boolean,
  peekHref?: PeekHref,
): ReactNode {
  const { topology } = data;
  if (id !== "topology" || !data.isometricMap || !topology || topology === "failed")
    return widgetBody(id, data, linked, peekHref);
  return (
    <IsoMap
      projectId={data.project.id}
      graph={topology}
      range={data.rangeParam}
      linked={linked}
      empty={{ window: data.window, tracesSeen: data.tracesSeen }}
    />
  );
}
