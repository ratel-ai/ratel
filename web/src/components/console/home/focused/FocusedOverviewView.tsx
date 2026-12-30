import { Badge, StatusDot } from "@ratel/design-system/badge";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import { type ReactNode, Suspense } from "react";
import {
  AddWidgetDialog,
  EditBar,
  EditButton,
  HeaderInEditMode,
} from "@/components/console/home/focused/EditMode";
import { HistoryDialog } from "@/components/console/home/focused/HistoryDialog";
import {
  type ItemFrames,
  itemBodies,
  itemFrames,
} from "@/components/console/home/focused/item-bodies";
import { OverviewGrid } from "@/components/console/home/focused/OverviewGrid";
import {
  type LayoutActions,
  OverviewLayoutProvider,
} from "@/components/console/home/focused/OverviewLayout";
import { type WidgetBodies, widgetBodies } from "@/components/console/home/focused/widget-bodies";
import { OverviewSkeleton } from "@/components/console/home/OverviewSkeleton";
import { formatTimestamp } from "@/lib/synthesis/traces/format";
import type { FocusedOverviewBase, FocusedOverviewData } from "@/lib/views/home/focused-load";
import { relativeTimeLabel } from "@/lib/views/intents/adaptive-view";
import type { LayoutSnapshot } from "@/lib/views/overview-layout/actions";

/** Fresh enough to call the connection live. */
const LIVE_MS = 24 * 60 * 60 * 1_000;

/**
 * The recap Overview, loaded: the widgets a person chose, where they put them. Everything else is
 * a click away. The page streams the same frame and sections (`FocusedOverviewPage`).
 */
export function FocusedOverviewView({
  data,
  now,
  linked,
  saved,
  layoutActions,
  startEditing,
  actions,
  contextPanel,
  agentPanel,
  notice,
}: {
  data: FocusedOverviewData;
  now: Date;
  /** The Agents and MCP servers pages exist. */
  linked: boolean;
  /** The state that `data.layout` is of. */
  saved: Pick<LayoutSnapshot, "revision" | "undo">;
  /** Changes the layout; null where nobody may. */
  layoutActions: LayoutActions | null;
  /** Draws edit mode at first, in a test. */
  startEditing?: boolean;
  /** Header actions owned by the page, such as the tour. */
  actions?: ReactNode;
  /** The `?peek=context` panel, rendered by the page. */
  contextPanel?: ReactNode;
  /**
   * The project agent's panel: above the widgets, or in the grid's agent cell
   * when the layout has one.
   */
  agentPanel?: ReactNode;
  /** Shown above the widgets once data is in, e.g. spans that carry no model call. */
  notice?: ReactNode;
}) {
  const inGrid = agentInGrid(data.layout);
  return (
    <OverviewFrame
      project={data.project}
      initial={{ layout: data.layout, ...saved }}
      layoutActions={data.hasTelemetry ? layoutActions : null}
      telemetry={data.hasTelemetry}
      startEditing={startEditing}
      status={<OverviewStatus data={data} now={now} />}
      actions={actions}
      agentPanel={inGrid ? undefined : agentPanel}
      body={
        <OverviewBody
          data={data}
          linked={linked}
          notice={notice}
          {...(inGrid ? { agentBlock: agentPanel } : {})}
        />
      }
      contextPanel={contextPanel}
    />
  );
}

/**
 * What the Overview draws before its data: the header with the project's name, and where each
 * section goes. The page fills `status`, `agentPanel`, `body` and `contextPanel` as they load.
 */
export function OverviewFrame({
  project,
  initial,
  layoutActions,
  telemetry,
  startEditing,
  status,
  actions,
  agentPanel,
  body,
  contextPanel,
}: {
  project: FocusedOverviewData["project"];
  initial: LayoutSnapshot;
  /** Changes the layout; null where nobody may. */
  layoutActions: LayoutActions | null;
  /** The project has telemetry, or its promise: the layout is read-only until it lands true. */
  telemetry: boolean | Promise<boolean>;
  startEditing?: boolean;
  /** The header's own actions: how data arrives and Edit (`OverviewStatus`). */
  status: ReactNode;
  /** Header actions owned by the page, after `status`. */
  actions?: ReactNode;
  agentPanel?: ReactNode;
  /** The widgets (`OverviewBody`). */
  body: ReactNode;
  contextPanel?: ReactNode;
}) {
  return (
    <OverviewLayoutProvider
      initial={initial}
      actions={layoutActions}
      telemetry={telemetry}
      startEditing={startEditing}
    >
      <Page>
        <EditBar />
        <HeaderInEditMode>
          <PageHeader
            title={<OverviewTitle project={project} />}
            actions={
              <>
                {status}
                {actions}
              </>
            }
          />
        </HeaderInEditMode>
        {/* Wide: the widget grid and the map use the whole screen, not a 1200px column. */}
        <PageBody wide>
          <OverviewContent project={project} agentPanel={agentPanel} body={body} />
        </PageBody>
        {contextPanel}
        <AddWidgetDialog />
        <HistoryDialog />
      </Page>
    </OverviewLayoutProvider>
  );
}

/** The header's title: the project's name, and Sample data on the demo project. */
export function OverviewTitle({
  project,
}: {
  project: Pick<FocusedOverviewData["project"], "name" | "isDemo">;
}) {
  return (
    <span className="inline-flex items-center gap-2">
      {project.name}
      {project.isDemo ? <Badge tone="info">Sample data</Badge> : null}
    </span>
  );
}

/**
 * The Overview's body for a page that draws its header first (`OverviewLayoutHost`): the layout's
 * provider around the agent panel, the widgets, the context panel and the
 * dialogs. The header reads the provider's state through the host.
 */
export function OverviewSections({
  project,
  initial,
  layoutActions,
  telemetry,
  agentPanel,
  body,
  contextPanel,
}: {
  project: FocusedOverviewData["project"];
  initial: LayoutSnapshot;
  layoutActions: LayoutActions | null;
  telemetry: boolean | Promise<boolean>;
  agentPanel?: ReactNode;
  body: ReactNode;
  contextPanel?: ReactNode;
}) {
  return (
    <OverviewLayoutProvider initial={initial} actions={layoutActions} telemetry={telemetry}>
      {/* The widgets under the panel wait for the promise of it: it is as tall as what it says. */}
      <Suspense fallback={<OverviewSkeleton />}>
        <OverviewContent project={project} agentPanel={agentPanel} body={body} />
      </Suspense>
      {contextPanel}
      <AddWidgetDialog />
      <HistoryDialog />
    </OverviewLayoutProvider>
  );
}

function OverviewContent({
  project,
  agentPanel,
  body,
}: {
  project: FocusedOverviewData["project"];
  agentPanel?: ReactNode;
  body: ReactNode;
}) {
  return (
    <>
      {agentPanel}
      {project.isDemo ? <DemoNotice projectId={project.id} projectName={project.name} /> : null}
      {body}
    </>
  );
}

/** The header's own actions. Edit shows only with telemetry, as the layout is not editable without. */
export function OverviewStatus({ data, now }: { data: FocusedOverviewBase; now: Date }) {
  return (
    <>
      {data.telemetryRead || data.lastEventAt ? (
        <TelemetryStatus lastEventAt={data.lastEventAt} now={now} />
      ) : null}
      {data.hasTelemetry ? <EditButton /> : null}
    </>
  );
}

/**
 * Whether the layout holds the agent's block: the agent's panel is then a cell
 * of the grid, which the member and the agent arrange like any widget.
 */
export function agentInGrid(layout: FocusedOverviewData["layout"]): boolean {
  return layout.some(({ id }) => id === "agent");
}

/** The widgets in their places; none until the first event arrives. */
export function OverviewBody({
  data,
  linked,
  notice,
  agentBlock,
}: {
  data: FocusedOverviewData;
  linked: boolean;
  /** Above the widgets once data is in, e.g. spans that carry no model call. */
  notice?: ReactNode;
  /** The agent's panel for the grid's agent cell (`agentInGrid`). */
  agentBlock?: ReactNode;
}) {
  // Without telemetry nothing was read: the bodies are not drawn.
  const read = data.hasTelemetry;
  return (
    <OverviewWidgets
      hasTelemetry={read}
      bodies={read ? { ...widgetBodies(data, linked), ...itemBodies(data) } : ({} as WidgetBodies)}
      items={read ? itemFrames(data) : {}}
      notice={notice}
      {...(agentBlock !== undefined ? { agentBlock } : {})}
    />
  );
}

/** The widgets with their bodies, drawn or streaming; without telemetry only the agent's panel. */
export function OverviewWidgets({
  hasTelemetry,
  bodies,
  items,
  notice,
  agentBlock,
}: {
  hasTelemetry: boolean;
  bodies: WidgetBodies;
  items: ItemFrames;
  notice?: ReactNode;
  /** The agent's panel for the grid's agent cell (`agentInGrid`). */
  agentBlock?: ReactNode;
}) {
  // Before the first event no widget has anything to show: the setup card, in the agent's panel, is
  // the page.
  if (!hasTelemetry) return agentBlock ?? null;
  return (
    <>
      {notice}
      <OverviewGrid
        bodies={
          agentBlock !== undefined
            ? { ...bodies, agent: <AgentBlock>{agentBlock}</AgentBlock> }
            : bodies
        }
        items={items}
      />
    </>
  );
}

/**
 * The agent's block in the grid: its cell has a height, and what is taller scrolls inside it. A box
 * that scrolls cuts what goes out of it. So it reaches out of its cell, over the gap, by the shadow
 * of a card (`surface-split`: 28 px down, 10 px to each side) and by a focus ring at the top. Its
 * padding gives that back, and nothing moves.
 */
function AgentBlock({ children }: { children: ReactNode }) {
  return (
    <div
      data-agent-block=""
      className="-mx-2.5 -mt-1 -mb-7 flex min-h-0 flex-auto flex-col overflow-y-auto px-2.5 pt-1 pb-7"
    >
      {children}
    </div>
  );
}

/* - Header ------------------------------------------------------------------- */

function TelemetryStatus({ lastEventAt, now }: { lastEventAt: Date | null; now: Date }) {
  if (!lastEventAt) return <StatusDot tone="neutral" label="No data yet" />;
  const live = now.getTime() - lastEventAt.getTime() < LIVE_MS;
  return (
    <span title={`Last event ${formatTimestamp(lastEventAt)}`}>
      <StatusDot
        tone={live ? "success" : "neutral"}
        label={live ? "Receiving data" : `Last event ${relativeTimeLabel(lastEventAt, now)}`}
      />
    </span>
  );
}

function DemoNotice({ projectId, projectName }: { projectId: string; projectName: string }) {
  return (
    <div data-tour="demo-notice">
      <Callout
        title={`${projectName} is sample data`}
        action={
          <Link href="/onboarding" className={buttonVariants({ variant: "secondary", size: "sm" })}>
            Create your own project
          </Link>
        }
      >
        Every run, cost and fix here is made up.{" "}
        <Link
          href={`/project/${encodeURIComponent(projectId)}/settings/danger`}
          className="text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg-muted"
        >
          Delete it
        </Link>{" "}
        when you are done.
      </Callout>
    </div>
  );
}
