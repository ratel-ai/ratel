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
import { LinkSwitch } from "@/components/console/settings/LinkSwitch";
import { formatTimestamp } from "@/lib/synthesis/traces/format";
import type { FocusedOverviewBase, FocusedOverviewData } from "@/lib/views/home/focused-load";
import { OVERVIEW_WINDOWS, overviewRangeParam } from "@/lib/views/home/overview-model";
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
  setup,
  contextPanel,
  agentPanel,
  notice,
  revamp = false,
}: {
  data: FocusedOverviewData;
  /** `consoleRevamp` (FCI-42): the one-line sample-data notice above the cards' top. */
  revamp?: boolean;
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
  /** Shown instead of the cards until the first event arrives. */
  setup: ReactNode;
  /** The `?peek=context` panel, rendered by the page. */
  contextPanel?: ReactNode;
  /**
   * The project agent's panel (the `agents` flag): above the widgets, or in the grid's agent cell
   * when the layout has one (`overviewSetup`).
   */
  agentPanel?: ReactNode;
  /** Shown above the widgets once data is in, e.g. spans that carry no model call. */
  notice?: ReactNode;
}) {
  const inGrid = agentInGrid(data.layout);
  return (
    <OverviewFrame
      project={data.project}
      revamp={revamp}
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
          setup={setup}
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
  revamp = false,
  initial,
  layoutActions,
  telemetry,
  startEditing,
  status,
  actions,
  agentPanel,
  onboarding,
  body,
  contextPanel,
}: {
  project: FocusedOverviewData["project"];
  /**
   * `consoleRevamp` (FCI-42): the sample-data notice is one line above the cards' top, not a
   * callout under them. A promise streams the notice in once the flag is read.
   */
  revamp?: boolean | Promise<boolean>;
  initial: LayoutSnapshot;
  /** Changes the layout; null where nobody may. */
  layoutActions: LayoutActions | null;
  /** The project has telemetry, or its promise: the layout is read-only until it lands true. */
  telemetry: boolean | Promise<boolean>;
  startEditing?: boolean;
  /** The header's own actions: how data arrives, the window and Edit (`OverviewStatus`). */
  status: ReactNode;
  /** Header actions owned by the page, after `status`. */
  actions?: ReactNode;
  agentPanel?: ReactNode;
  /** The setup steps left (`OnboardingChecklist`), above the agent panel. */
  onboarding?: ReactNode;
  /** The widgets, or the setup guide (`OverviewBody`). */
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
            title={
              <span className="inline-flex items-center gap-2">
                {project.name}
                {project.isDemo ? <Badge tone="info">Sample data</Badge> : null}
              </span>
            }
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
          {onboarding}
          {/* `consoleRevamp`: the sample-data line first, then the cards' top. */}
          {project.isDemo ? <Demo project={project} revamp={revamp} place="top" /> : null}
          {agentPanel}
          {project.isDemo ? <Demo project={project} revamp={revamp} place="below" /> : null}
          {body}
        </PageBody>
        {contextPanel}
        <AddWidgetDialog />
        <HistoryDialog />
      </Page>
    </OverviewLayoutProvider>
  );
}

/** The header's own actions. Edit shows only with telemetry, as the layout is not editable without. */
export function OverviewStatus({ data, now }: { data: FocusedOverviewBase; now: Date }) {
  return (
    <>
      {data.telemetryRead || data.lastEventAt ? (
        <TelemetryStatus lastEventAt={data.lastEventAt} now={now} />
      ) : null}
      {data.hasTelemetry ? <WindowSwitch root={data.root} window={data.window} /> : null}
      {data.hasTelemetry ? <EditButton /> : null}
    </>
  );
}

/**
 * Whether the layout holds the agent's block (`overviewSetup`): the agent's panel is then a cell
 * of the grid, which the member and the agent arrange like any widget.
 */
export function agentInGrid(layout: FocusedOverviewData["layout"]): boolean {
  return layout.some(({ id }) => id === "agent");
}

/** The widgets in their places, or the setup guide until the first event arrives. */
export function OverviewBody({
  data,
  linked,
  setup,
  notice,
  agentBlock,
}: {
  data: FocusedOverviewData;
  linked: boolean;
  setup: ReactNode;
  /** Above the widgets once data is in, e.g. spans that carry no model call. */
  notice?: ReactNode;
  /** The agent's panel for the grid's agent cell (`agentInGrid`). */
  agentBlock?: ReactNode;
}) {
  // Without telemetry nothing was read: the bodies are not drawn, only the setup guide.
  const read = data.hasTelemetry;
  return (
    <OverviewWidgets
      hasTelemetry={read}
      bodies={read ? { ...widgetBodies(data, linked), ...itemBodies(data) } : ({} as WidgetBodies)}
      items={read ? itemFrames(data) : {}}
      setup={setup}
      notice={notice}
      {...(agentBlock !== undefined ? { agentBlock } : {})}
    />
  );
}

/** The widgets with their bodies, drawn or streaming, or the setup guide without telemetry. */
export function OverviewWidgets({
  hasTelemetry,
  bodies,
  items,
  setup,
  notice,
  agentBlock,
}: {
  hasTelemetry: boolean;
  bodies: WidgetBodies;
  items: ItemFrames;
  setup: ReactNode;
  notice?: ReactNode;
  /** The agent's panel for the grid's agent cell (`agentInGrid`). */
  agentBlock?: ReactNode;
}) {
  // Before the first event there is no grid: the agent's panel stays, above the setup guide.
  if (!hasTelemetry) {
    return agentBlock !== undefined ? (
      <div className="flex flex-col gap-6">
        {agentBlock}
        {setup}
      </div>
    ) : (
      setup
    );
  }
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

/** The agent's block in the grid: its cell has a height, and what is taller scrolls inside it. */
function AgentBlock({ children }: { children: ReactNode }) {
  return <div className="flex h-full min-h-0 flex-col overflow-y-auto">{children}</div>;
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

/** The window as links, so it lives in the URL and survives a reload. */
function WindowSwitch({ root, window }: { root: string; window: number }) {
  return (
    <LinkSwitch
      label="Time window"
      options={OVERVIEW_WINDOWS.map((option) => ({
        href: option === 7 ? root : `${root}?range=${overviewRangeParam(option)}`,
        label: `${option} days`,
        active: option === window,
      }))}
    />
  );
}

type DemoProps = {
  project: FocusedOverviewData["project"];
  revamp: boolean | Promise<boolean>;
  /** Above the agent's panel (the revamp's line) or below it (the callout). */
  place: "top" | "below";
};

/** The sample-data notice in its place: a line on top with `consoleRevamp`, else the callout below. */
function Demo(props: DemoProps) {
  if (typeof props.revamp !== "boolean") {
    return (
      <Suspense fallback={null}>
        <DemoWhenRead {...props} revamp={props.revamp} />
      </Suspense>
    );
  }
  const { project, revamp, place } = props;
  if (revamp !== (place === "top")) return null;
  return revamp ? (
    <DemoLine projectId={project.id} projectName={project.name} />
  ) : (
    <DemoNotice projectId={project.id} projectName={project.name} />
  );
}

async function DemoWhenRead({ revamp, ...props }: DemoProps & { revamp: Promise<boolean> }) {
  return <Demo {...props} revamp={await revamp} />;
}

/** The sample-data notice as one quiet line (`consoleRevamp`), with the same two ways out. */
function DemoLine({ projectId, projectName }: { projectId: string; projectName: string }) {
  const link =
    "text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg-muted";
  return (
    <p className="mb-6 text-ui text-fg-muted" data-tour="demo-notice">
      {projectName} is sample data: every run, cost and card here is made up.{" "}
      <Link href="/onboarding" className={link}>
        Create your own project
      </Link>{" "}
      or{" "}
      <Link href={`/project/${encodeURIComponent(projectId)}/settings/danger`} className={link}>
        delete it
      </Link>
      .
    </p>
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
