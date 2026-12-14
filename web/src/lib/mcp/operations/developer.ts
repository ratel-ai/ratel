import { z } from "zod";
import { keysMadeWith } from "@/lib/console/connect/origin";
import { type ConnectOrigin, connectOriginsForKeys } from "@/lib/console/connect/queries";
import {
  buildQuickstartSet,
  QUICKSTART_CAPTURE_ENV,
  QUICKSTART_CAPTURE_MODE,
  QUICKSTART_KEY_ENV,
  QUICKSTART_LANG_LABELS,
  QUICKSTART_LANGS,
} from "@/lib/console/onboarding/quickstart";
import {
  sdkEventLabel,
  sourceStatusNote,
  summaryVerdict,
  toDropView,
  toRejectView,
  toSdkEventView,
} from "@/lib/console/settings/sdk-events";
import {
  countRuntimeEventRejects,
  countRuntimeEvents,
  getRuntimeEvent,
  listRuntimeEventFacets,
  listRuntimeEventRejects,
  listRuntimeEvents,
  type RuntimeEventClientDropGroup,
  type RuntimeEventFacets,
  type RuntimeEventFilters,
  type RuntimeEventRejectRow,
  type RuntimeEventRow,
  summarizeRuntimeEventClientDrops,
  sumRuntimeEventClientDrops,
} from "@/lib/ingest/runtime-events/queries";
import {
  countRuntimeEventsByTypeAndSubject,
  type RuntimeEventCount,
  type RuntimeEventCountFilters,
} from "@/lib/ingest/runtime-events/tool-call-stats";
import type { RuntimeEventsRange } from "@/lib/ingest/runtime-events/view";
import { notFound } from "@/lib/mcp/errors";
import {
  type ContentAccessDeps,
  contentHint,
  mayReadContent,
  readContentOptIn,
  withheldMarker,
} from "@/lib/mcp/operations/content-access";
import { projectScoped } from "@/lib/mcp/operations/params";
import {
  countRuntimeEventsByTypeAndSubjectCh,
  countRuntimeEventsCh,
  getRuntimeEventCh,
  listRuntimeEventFacetsCh,
  listRuntimeEventsCh,
  onTraceStore,
  summarizeRuntimeEventClientDropsCh,
  sumRuntimeEventClientDropsCh,
} from "@/lib/mcp/operations/trace-events-clickhouse";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { capRows, limitParam, MAX_LIMIT, TruncationTracker } from "@/lib/mcp/serialize";
import { resolveWindow, windowParams } from "@/lib/mcp/windows";
import { type ApiKeyRecord, toApiKeySummary } from "@/lib/platform/api-key-actions";
import {
  type BoundReadDb,
  readTimeoutMs,
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { getProjectById, listApiKeysForProject } from "@/lib/platform/projects/queries";
import { publicUrl } from "@/lib/platform/public-url";
import { buildTracesPrompt } from "@/lib/views/sandboxes/setup-prompt";

/**
 * Settings › Developer and Settings › API keys over MCP. Owned: upstream also reads Models ›
 * Tool Picker usage (`get_tool_picker_usage`); the Tool Picker and its ledger stay private.
 *
 * Every read is the one those pages make: the SDK event reads from
 * `lib/runtime-events/queries.ts` shaped by `lib/settings/v2/sdk-events.ts`,
 * the key list through `toApiKeySummary` (no hash, no plaintext), the
 * quickstart from `lib/quickstart.ts`. As on the Developer page, the counts
 * and facets run under the short supplementary statement timeout and degrade
 * to null on their own, while the list itself runs under the normal one and a
 * timeout there is reported as such. An event's payload, and a subject that is
 * an end user's search, are captured text (`mayReadContent`).
 */

type WindowFilters = Pick<RuntimeEventFilters, "sourceId" | "since" | "until">;
type ListFilters = WindowFilters & Pick<RuntimeEventFilters, "type" | "limit">;

export interface DeveloperOperationDeps extends ContentAccessDeps {
  countRuntimeEvents: (projectId: string, filters: WindowFilters) => Promise<number>;
  sumRuntimeEventClientDrops: (projectId: string, filters: WindowFilters) => Promise<number>;
  countRuntimeEventRejects: (projectId: string, filters: WindowFilters) => Promise<number>;
  listRuntimeEvents: (projectId: string, filters: ListFilters) => Promise<RuntimeEventRow[]>;
  listRuntimeEventRejects: (
    projectId: string,
    filters: ListFilters,
  ) => Promise<RuntimeEventRejectRow[]>;
  summarizeRuntimeEventClientDrops: (
    projectId: string,
    filters: WindowFilters & { limit?: number },
  ) => Promise<RuntimeEventClientDropGroup[]>;
  countRuntimeEventsByTypeAndSubject: (
    projectId: string,
    filters: RuntimeEventCountFilters,
  ) => Promise<RuntimeEventCount[]>;
  listRuntimeEventFacets: (projectId: string) => Promise<RuntimeEventFacets>;
  getRuntimeEvent: (projectId: string, identifier: string) => Promise<RuntimeEventRow | null>;
  listApiKeysForProject: (projectId: string) => Promise<ApiKeyRecord[]>;
  /** How `ratel connect` made these keys, for the ones it made. */
  connectOriginsForKeys: (apiKeyIds: readonly string[]) => Promise<ConnectOrigin[]>;
  getProject: (projectId: string) => Promise<{ id: string; slug: string; name: string } | null>;
  publicUrl: (path: string) => string;
  now: () => Date;
}

/** A read under the statement timeout the Developer page gives it. */
function bounded<T>(
  operation: string,
  timeoutMs: number | null,
  load: (db: BoundReadDb) => Promise<T>,
): Promise<T> {
  return withStatementTimeout(load, { operation, timeoutMs });
}

export const defaultDeveloperDeps: DeveloperOperationDeps = {
  countRuntimeEvents: (projectId, filters) =>
    onTraceStore(
      () =>
        bounded("mcp_sdk_events_received", supplementaryReadTimeoutMs(), (db) =>
          countRuntimeEvents(projectId, filters, db),
        ),
      (client) => countRuntimeEventsCh(client, projectId, filters),
    ),
  sumRuntimeEventClientDrops: (projectId, filters) =>
    onTraceStore(
      () =>
        bounded("mcp_sdk_events_dropped", supplementaryReadTimeoutMs(), (db) =>
          sumRuntimeEventClientDrops(projectId, filters, db),
        ),
      (client) => sumRuntimeEventClientDropsCh(client, projectId, filters),
    ),
  countRuntimeEventRejects: (projectId, filters) =>
    bounded("mcp_sdk_events_rejected", supplementaryReadTimeoutMs(), (db) =>
      countRuntimeEventRejects(projectId, filters, db),
    ),
  listRuntimeEvents: (projectId, filters) =>
    bounded("mcp_sdk_events_list", readTimeoutMs(), (db) =>
      onTraceStore(
        () => listRuntimeEvents(projectId, filters, db),
        (client) => listRuntimeEventsCh(client, db, projectId, filters),
      ),
    ),
  listRuntimeEventRejects: (projectId, filters) =>
    bounded("mcp_sdk_events_rejects", readTimeoutMs(), (db) =>
      listRuntimeEventRejects(projectId, filters, db),
    ),
  summarizeRuntimeEventClientDrops: (projectId, filters) =>
    onTraceStore(
      () =>
        bounded("mcp_sdk_events_drop_groups", readTimeoutMs(), (db) =>
          summarizeRuntimeEventClientDrops(projectId, filters, db),
        ),
      (client) => summarizeRuntimeEventClientDropsCh(client, projectId, filters),
    ),
  countRuntimeEventsByTypeAndSubject: (projectId, filters) =>
    onTraceStore(
      () =>
        bounded("mcp_sdk_events_counts", readTimeoutMs(), (db) =>
          countRuntimeEventsByTypeAndSubject(projectId, filters, db),
        ),
      (client) => countRuntimeEventsByTypeAndSubjectCh(client, projectId, filters),
    ),
  listRuntimeEventFacets: (projectId) =>
    bounded("mcp_sdk_events_facets", supplementaryReadTimeoutMs(), (db) =>
      onTraceStore(
        () => listRuntimeEventFacets(projectId, {}, db),
        (client) => listRuntimeEventFacetsCh(client, db, projectId),
      ),
    ),
  getRuntimeEvent: (projectId, identifier) =>
    bounded("mcp_sdk_event", supplementaryReadTimeoutMs(), (db) =>
      onTraceStore(
        () => getRuntimeEvent(projectId, identifier, db),
        (client) => getRuntimeEventCh(client, db, projectId, identifier),
      ),
    ),
  listApiKeysForProject: (projectId) => listApiKeysForProject(projectId),
  connectOriginsForKeys: (apiKeyIds) => connectOriginsForKeys(apiKeyIds),
  getProject: (projectId) => getProjectById(projectId),
  publicUrl,
  now: () => new Date(),
  contentOptIn: readContentOptIn,
};

const RANGE_DAYS: Record<RuntimeEventsRange, number> = { "24h": 1, "7d": 7, "30d": 30 };
/** The widest since/until window list_sdk_events reads. */
const MAX_WINDOW_DAYS = 90;

/** Payload text carried by get_sdk_event before it says it was cut. */
export const SDK_EVENT_PAYLOAD_CHARS = 4_000;
const SUBJECT_CHARS = 200;
const ERROR_CHARS = 300;
const FACET_TYPES = 50;
const FACET_SOURCES = 25;

/** Read one supplementary number; a failure costs that number, not the answer (the page's rule). */
async function orNull<T>(
  ctx: OperationContext,
  operation: string,
  load: () => Promise<T>,
): Promise<T | null> {
  try {
    return await load();
  } catch (error) {
    ctx.logger.warn({ err: error, operation }, "mcp supplementary read failed");
    return null;
  }
}

function summarizeEvent(row: RuntimeEventRow, tracker: TruncationTracker, content: boolean) {
  // The trace root only builds console links, which an agent cannot follow; the ids are kept instead.
  const view = toSdkEventView(row, "");
  // A search event's subject is its query: an end user's words.
  const subject = !content && row.query ? null : view.subject;
  return {
    identifier: view.identifier,
    type: view.type,
    label: view.label,
    subject: subject === null ? null : tracker.text(subject, SUBJECT_CHARS),
    source: view.source,
    sourceStatus: view.sourceStatus,
    at: view.at,
    receivedAt: view.receivedAt,
    durationMs: view.durationMs,
    error: view.error === null ? null : tracker.text(view.error, ERROR_CHARS),
    traceId: view.ids.trace,
    spanId: view.ids.span,
    invocationId: view.ids.invocation,
    values: view.values,
  };
}

/** A search's subject would be its query, an end user's words: the counts never group on it. */
function summarizeCount(count: RuntimeEventCount) {
  return {
    type: count.type,
    label: sdkEventLabel(count.type),
    subject: count.subject,
    count: count.count,
  };
}

function viewHint(view: "events" | "counts" | "rejects" | "drops", clamped: boolean): string {
  const hint =
    view === "events"
      ? "Rows are newest first. get_sdk_event with an identifier returns its payload; get_trace takes a traceId."
      : view === "counts"
        ? "Counts cover the whole window, largest first. get_tool_call_stats adds errors and p50/p95 per tool."
        : "Rejects and drops never became events. Fix the reason given, then check view events again.";
  return clamped ? `The window was cut to ${MAX_WINDOW_DAYS} days. ${hint}` : hint;
}

function summarizeReject(row: RuntimeEventRejectRow) {
  const { key: _key, ...view } = toRejectView(row);
  return view;
}

function summarizeDrop(group: RuntimeEventClientDropGroup) {
  const { key: _key, ...view } = toDropView(group);
  return view;
}

function summarizeFacets(facets: RuntimeEventFacets | null, tracker: TruncationTracker) {
  if (!facets) return null;
  return {
    types: tracker
      .take(capRows(facets.types, FACET_TYPES))
      .map((type) => ({ type, label: sdkEventLabel(type) })),
    sources: tracker.take(capRows(facets.sources, FACET_SOURCES)).map((source) => ({
      sourceId: source.sourceId,
      status: source.status,
      note: sourceStatusNote(source.status),
      lastSeenAt: source.lastSeenAt.toISOString(),
    })),
  };
}

export function developerOperations(
  deps: DeveloperOperationDeps = defaultDeveloperDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "list_sdk_events",
      domain: "observability",
      title: "SDK events",
      description:
        "What Settings \u203a Developer shows: SDK events over 24h, 7d or 30d (or since/until, at most 90 days) with received, dropped and rejected counts, type and source facets, and the newest rows. view counts: event counts per type and subject (tool, skill, server); view rejects: events Ratel refused (reason, size); view drops: what the SDK dropped. get_sdk_event returns one payload.",
      keywords: [
        "sdk events",
        "runtime events",
        "rejected events",
        "dropped events",
        "developer",
        "ingest",
        "sdk not sending",
        "event counts",
      ],
      scope: "project",
      mutates: false,
      params: z.object({
        ...projectScoped,
        range: z
          .enum(["24h", "7d", "30d"])
          .default("7d")
          .describe("The window, as on the Developer page. since/until replace it."),
        ...windowParams,
        view: z
          .enum(["events", "counts", "rejects", "drops"])
          .default("events")
          .describe(
            "events: what arrived. counts: how many per type and subject. rejects: what Ratel refused. drops: what the SDK reported dropping.",
          ),
        type: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe("Only this event type, e.g. invoke_error. See facets.types."),
        sourceId: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .optional()
          .describe("Only this SDK source. See facets.sources."),
        limit: limitParam,
      }),
      async execute(ctx, params) {
        const tracker = new TruncationTracker();
        const window = resolveWindow(
          params,
          { defaultDays: RANGE_DAYS[params.range], maxDays: MAX_WINDOW_DAYS },
          deps.now(),
        );
        const { since, until } = window;
        // The summary answers for the window (and source); the lists also honor the type filter.
        const windowFilters: WindowFilters = { sourceId: params.sourceId, since, until };
        const listFilters: ListFilters = {
          ...windowFilters,
          type: params.type,
          limit: params.limit + 1,
        };

        const [received, dropped, rejected, facets, rows] = await Promise.all([
          orNull(ctx, "sdk_events_received", () =>
            deps.countRuntimeEvents(ctx.projectId, windowFilters),
          ),
          orNull(ctx, "sdk_events_dropped", () =>
            deps.sumRuntimeEventClientDrops(ctx.projectId, windowFilters),
          ),
          orNull(ctx, "sdk_events_rejected", () =>
            deps.countRuntimeEventRejects(ctx.projectId, windowFilters),
          ),
          orNull(ctx, "sdk_events_facets", () => deps.listRuntimeEventFacets(ctx.projectId)),
          params.view === "events"
            ? deps.listRuntimeEvents(ctx.projectId, listFilters).then((list) => ({ events: list }))
            : params.view === "counts"
              ? deps
                  .countRuntimeEventsByTypeAndSubject(ctx.projectId, {
                    ...listFilters,
                    since,
                    until,
                  })
                  .then((list) => ({ counts: list }))
              : params.view === "rejects"
                ? deps
                    .listRuntimeEventRejects(ctx.projectId, listFilters)
                    .then((list) => ({ rejects: list }))
                : deps
                    .summarizeRuntimeEventClientDrops(ctx.projectId, {
                      ...windowFilters,
                      limit: params.limit + 1,
                    })
                    .then((list) => ({ drops: list })),
        ]);

        const activeSources = facets
          ? facets.sources.filter((source) => source.status === "active").length
          : null;
        const summary = { received, dropped, rejected, activeSources };
        const verdict = summaryVerdict({
          received,
          dropped,
          rejected,
          sources: activeSources ?? 0,
        });

        const content =
          "events" in rows && rows.events.some((row) => row.query)
            ? await mayReadContent(ctx, deps)
            : true;
        const list =
          "events" in rows
            ? {
                events: tracker
                  .take(capRows(rows.events, params.limit))
                  .map((row) => summarizeEvent(row, tracker, content)),
              }
            : "counts" in rows
              ? { counts: tracker.take(capRows(rows.counts, params.limit)).map(summarizeCount) }
              : "rejects" in rows
                ? {
                    rejects: tracker.take(capRows(rows.rejects, params.limit)).map(summarizeReject),
                  }
                : { drops: tracker.take(capRows(rows.drops, params.limit)).map(summarizeDrop) };

        return {
          data: {
            view: params.view,
            range: params.range,
            summary,
            verdict: verdict?.text ?? null,
            facets: summarizeFacets(facets, tracker),
            ...list,
            ...withheldMarker(content),
          },
          truncated: tracker.value,
          window: window.toJSON(),
          hint: contentHint(content, viewHint(params.view, window.clamped)),
        };
      },
    }),
    defineOperation({
      id: "get_sdk_event",
      domain: "observability",
      title: "SDK event payload",
      description:
        "One SDK event as Settings › Developer opens it: its type, source, timing, ids and the payload exactly as the SDK sent it, cut at 4000 characters. Take the identifier from list_sdk_events.",
      keywords: ["sdk event", "payload", "runtime event", "event detail"],
      scope: "project",
      mutates: false,
      params: z.object({
        ...projectScoped,
        identifier: z
          .string()
          .trim()
          .min(1)
          .max(512)
          .describe(
            "The event's identifier from list_sdk_events: the SDK's event id, or the stored row id.",
          ),
      }),
      async execute(ctx, params) {
        const row = await deps.getRuntimeEvent(ctx.projectId, params.identifier);
        if (!row) throw notFound("SDK event");
        const content = await mayReadContent(ctx, deps);
        const tracker = new TruncationTracker();
        const json = JSON.stringify(row.payload ?? {});
        return {
          data: {
            event: summarizeEvent(row, tracker, content),
            // The payload is the SDK's as sent: queries, arguments and results included.
            payload: content ? tracker.text(json, SDK_EVENT_PAYLOAD_CHARS) : null,
            payloadChars: json.length,
            ...withheldMarker(content),
          },
          truncated: tracker.value,
          hint: contentHint(
            content,
            tracker.value
              ? "The payload was cut; the full one is in Settings › Developer."
              : undefined,
          ),
        };
      },
    }),
    defineOperation({
      id: "list_api_keys",
      domain: "account",
      title: "API keys",
      description:
        "The project's API keys as Settings › API keys lists them: name, prefix, access (full, read_only, ingest or custom, with its scopes; publishable keys are safe to ship in an app), status, created, last used and expiry; madeWith for a key ratel connect issued. Never the key itself. Keys are created and revoked in the console; get_sdk_setup shows how to use one.",
      keywords: ["api keys", "keys", "credentials", "expired key", "last used", "rtl_"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const now = deps.now();
        const keys = await deps.listApiKeysForProject(ctx.projectId);
        const tracker = new TruncationTracker();
        const page = tracker.take(capRows(keys, MAX_LIMIT));
        const madeWith = keysMadeWith(await deps.connectOriginsForKeys(page.map((key) => key.id)));
        const callerKeyId = ctx.auth.kind === "api-key" ? ctx.auth.apiKeyId : null;
        return {
          data: {
            count: page.length,
            keys: page.map((key) => {
              // toApiKeySummary is the allowlist: id, name, prefix, access, dates, status. No hash or plaintext.
              const summary = toApiKeySummary(key, now);
              return {
                id: summary.id,
                name: summary.name,
                keyPrefix: summary.keyPrefix,
                access: summary.access,
                scopes: summary.scopes,
                publishable: summary.publishable,
                status: summary.status,
                createdAt: summary.createdAt,
                lastUsedAt: summary.lastUsedAt,
                expiresAt: summary.expiresAt,
                usedByThisSession: summary.id === callerKeyId,
                ...(madeWith.has(summary.id) ? { madeWith: madeWith.get(summary.id) } : {}),
              };
            }),
          },
          truncated: tracker.value,
        };
      },
    }),
    defineOperation({
      id: "get_sdk_setup",
      domain: "account",
      title: "SDK setup",
      description:
        "The quickstart Settings › API keys shows: the traces endpoint, the key's env var, an install line and snippet per tab (OTel exporter env vars, TypeScript, Python, curl), and agentPrompt, the onboarding's prompt for a coding agent. captureContent adds the capture lines. No key is inlined; list_api_keys shows the keys.",
      keywords: [
        "setup",
        "quickstart",
        "install sdk",
        "send traces",
        "endpoint",
        "snippet",
        "onboarding",
      ],
      scope: "project",
      mutates: false,
      params: z.object({
        ...projectScoped,
        captureContent: z
          .boolean()
          .default(false)
          .describe(
            "Include the opt-in lines that send search queries and tool arguments on spans.",
          ),
      }),
      async execute(ctx, params) {
        const project = await deps.getProject(ctx.projectId);
        if (!project) throw notFound("project");
        const endpoint = deps.publicUrl("/v1/traces");
        const snippets = buildQuickstartSet({
          endpoint,
          serviceName: project.slug,
          captureContent: params.captureContent,
        });
        return {
          data: {
            endpoint,
            serviceName: project.slug,
            keyEnvVar: QUICKSTART_KEY_ENV,
            ...(params.captureContent
              ? {
                  contentCapture: {
                    envVar: QUICKSTART_CAPTURE_ENV,
                    value: QUICKSTART_CAPTURE_MODE,
                  },
                }
              : {}),
            snippets: QUICKSTART_LANGS.map((lang) => ({
              lang,
              label: QUICKSTART_LANG_LABELS[lang],
              install: snippets[lang].install,
              code: snippets[lang].code,
            })),
            agentPrompt: buildTracesPrompt({
              projectName: project.name,
              projectId: project.id,
              ratelUrl: deps.publicUrl(""),
              serviceName: project.slug,
              endpoint,
              captureContent: params.captureContent,
            }),
          },
          hint: `Set ${QUICKSTART_KEY_ENV} to a key from Settings › API keys. After the first send, list_sdk_events and get_traces_ingest_diagnostics confirm it arrived.`,
        };
      },
    }),
  ];
}
