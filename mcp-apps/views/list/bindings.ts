import type { McpAppBinding } from "@/lib/mcp/apps/types";
import type { ListConfig } from "../../shell/config";
import type { ViewBindings } from "../../shell/types";

export type ListBinding = McpAppBinding & { config: ListConfig };

export const TASK_TONES = {
  failing: "danger",
  slow: "warning",
  watch: "info",
  healthy: "success",
} as const;
export const TASK_LABELS = { failing: "Failing", slow: "Slow", watch: "Watch", healthy: "Healthy" };
export const EVIDENCE_TONES = { early: "neutral", solid: "info", strong: "success" } as const;
export const EVIDENCE_LABELS = { early: "Early", solid: "Solid", strong: "Strong" };
export const SKILL_TONES = { published: "success", draft: "neutral", archived: "neutral" } as const;
export const SKILL_LABELS = { published: "Published", draft: "Draft", archived: "Archived" };
const SYNC_LABELS = { fresh: "Synced", stale: "Stale", inactive: "Inactive" };

/** Agent health's row status (components/health/v2/issue-rows.ts, ISSUE_TONE_LABEL). */
const ISSUE_TONES = { fix_now: "danger", watch: "warning", early: "neutral" } as const;
const ISSUE_TONE_LABELS = { fix_now: "Fix now", watch: "Watch", early: "Too early" };

/** A scorer's switch, and an alert's state as the Alerts page says it. */
export const SWITCH_TONES = { on: "success", off: "neutral" } as const;
export const SWITCH_LABELS = { on: "On", off: "Off" };
/** A project agent thread's state, as the Agent tab says it. */
export const THREAD_TONES = {
  running: "info",
  idle: "neutral",
  failed: "danger",
  stopped: "warning",
} as const;
export const THREAD_LABELS = {
  running: "Working",
  idle: "Answered",
  failed: "Failed",
  stopped: "Stopped",
};
/** A routine's switch and a routine run's status, as the Routines section says them. */
export const ROUTINE_TONES = { on: "success", paused: "neutral" } as const;
export const ROUTINE_LABELS = { on: "On", paused: "Paused" };
export const ROUTINE_RUN_TONES = {
  queued: "neutral",
  running: "info",
  succeeded: "success",
  failed: "danger",
  stopped: "warning",
} as const;
export const ROUTINE_RUN_LABELS = {
  queued: "Queued",
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
  stopped: "Stopped",
};
/** A memory item's scope and source, as the Memory section says them. */
export const MEMORY_SCOPE_TONES = { project: "accent", user: "neutral" } as const;
export const MEMORY_SCOPE_LABELS = { project: "Project", user: "Only you" };
export const MEMORY_SOURCE_LABELS = { card: "Card", thread: "Thread", user: "Member" };

/** Evals: a dataset's kind (lib/views/evals/datasets-page.ts), a run's state, a library scorer's source. */
export const DATASET_KINDS = {
  fixed: "Fixed rows",
  last_traces: "Last traces",
  task_traces: "Traces of a task",
  rql: "RQL query",
  auto: "Ratel chooses",
};
export const RUN_STATE_TONES = { running: "info", completed: "success" } as const;
export const RUN_STATE_LABELS = { running: "Running", completed: "Completed" };
const SCORER_SOURCE_LABELS = { project: "Project", predefined: "Pre-defined", eval: "An eval" };
/** A sandbox version's status (components/console/sandboxes/sandbox-status.tsx VERSION_STATUS). */
export const VERSION_STATUS_TONES = {
  uploading: "neutral",
  uploaded: "neutral",
  preparing: "info",
  ready: "success",
  failed: "danger",
  retired: "neutral",
} as const;
export const VERSION_STATUS_LABELS = {
  uploading: "Uploading",
  uploaded: "Waiting",
  preparing: "Preparing",
  ready: "Ready",
  failed: "Failed",
  retired: "Retired",
};

export const ALERT_TONES = {
  OK: "success",
  Alerting: "danger",
  "No data": "neutral",
  Paused: "neutral",
  "Needs attention": "warning",
} as const;

/** Lists of records: one view, the columns and filters per tool. */
export const listBindings: ListBinding[] = [
  {
    tool: "list_traces",
    config: {
      rows: "traces",
      rowKey: "traceId",
      title: "rootName",
      noun: { one: "run", many: "runs" },
      // components/traces/v2/RunsTable.tsx: status, the run, started, duration, tools, tokens, cost, in its cells.
      // `status`, `ask` and `tools` come with includeDetails; without them the span status and root name stand in.
      columns: [
        {
          key: "status",
          orKey: "statusCode",
          label: "Status",
          format: "status",
          width: "7rem",
          tones: {
            completed: "success",
            failed: "danger",
            incomplete: "neutral",
            "0": "neutral",
            "1": "success",
            "2": "danger",
          },
          labels: {
            completed: "Completed",
            failed: "Failed",
            incomplete: "Incomplete",
            "0": "Unset",
            "1": "OK",
            "2": "Error",
          },
        },
        { key: "ask", orKey: "rootName", label: "Run" },
        { key: "startedAt", label: "Started", format: "relative", width: "7rem" },
        { key: "durationMs", label: "Duration", format: "duration", width: "6rem" },
        {
          key: "tools",
          label: "Tools",
          format: "tools",
          hiddenBelow: "md",
          sortable: false,
          optional: true,
        },
        { key: "totalTokens", label: "Tokens", format: "number", width: "6rem", hiddenBelow: "sm" },
        { key: "costUsd", label: "Cost", format: "currency", width: "6rem", hiddenBelow: "sm" },
      ],
      search: ["rootName", "serviceName", "traceId", "ask"],
      filters: [
        {
          key: "statusCode",
          label: "Status",
          kind: "values",
          badgeLabels: { "0": "Unset", "1": "OK", "2": "Error" },
        },
        { key: "serviceName", label: "Service", kind: "values" },
        { key: "experimentName", label: "Experiment", kind: "values" },
      ],
      defaultSort: { key: "startedAt", direction: "desc" },
      // list_traces' `sort`: started, duration, tokens or cost, the most first.
      sortArg: {
        started: { key: "startedAt", direction: "desc" },
        duration: { key: "durationMs", direction: "desc" },
        tokens: { key: "totalTokens", direction: "desc" },
        cost: { key: "costUsd", direction: "desc" },
      },
      detail: { tool: "get_trace", args: { traceId: "traceId" } },
      cursor: { next: "nextCursor", param: "cursor" },
      empty: {
        title: "No runs in this window",
        description:
          "Runs appear once your agent sends traces. Widen the window or clear the filters.",
      },
    },
  },
  {
    tool: "list_intents",
    config: {
      rows: "intents",
      rowKey: "id",
      title: "name",
      noun: { one: "intent", many: "intents" },
      // components/intents/v2/TopicsTable.tsx: intent, asks, answered (its DotMeter), sentiment (its bar).
      columns: [
        { key: "name", label: "Intent", format: "entity", noun: "intent" },
        { key: "turns", label: "Asks", format: "number", width: "5.5rem" },
        {
          key: "answeredShare",
          label: "Answered",
          format: "meter",
          warnKey: "mostlyUnanswered",
          width: "10rem",
        },
        {
          key: "sentiment",
          label: "Sentiment",
          format: "sentiment",
          width: "7rem",
          hiddenBelow: "md",
        },
      ],
      search: ["name", "description"],
      filters: [{ key: "mostlyUnanswered", label: "Mostly unanswered", kind: "flag" }],
      defaultSort: { key: "turns", direction: "desc" },
      // list_intents' `sort`: busiest, least answered, most negative, or A to Z.
      sortArg: {
        turns: { key: "turns", direction: "desc" },
        answered: { key: "answeredShare", direction: "asc" },
        negative: { key: "sentiment", direction: "desc" },
        name: { key: "name", direction: "asc" },
      },
      detail: { tool: "get_intent", args: { intentId: "id" } },
      empty: {
        title: "No intents yet",
        description: "Intents appear after the first reading of your agent's conversations.",
      },
    },
  },
  {
    // components/tasks/TasksTable.tsx (Agent health's tasks): busiest first.
    tool: "list_tasks",
    config: {
      rows: "tasks",
      rowKey: "id",
      title: "name",
      noun: { one: "task", many: "tasks" },
      columns: [
        { key: "name", label: "Task", format: "entity", noun: "task" },
        { key: "status", label: "Status", format: "taskStatus", width: "6rem", hiddenBelow: "md" },
        { key: "runs", label: "Runs", format: "number", width: "5.5rem" },
        { key: "finishRate", label: "Finish rate", format: "share", width: "6.5rem" },
        {
          key: "correctionsPer100",
          label: "Self-corrections per 100 turns",
          format: "per100",
          width: "8rem",
          hiddenBelow: "md",
        },
        { key: "issues", label: "Issues", format: "number", width: "5rem", hiddenBelow: "sm" },
      ],
      search: ["name", "description"],
      filters: [{ key: "status", label: "Status", kind: "values", badgeLabels: TASK_LABELS }],
      defaultSort: { key: "runs", direction: "desc" },
      detail: { tool: "get_task", args: { taskId: "id" } },
      empty: {
        title: "No tasks yet",
        description: "Tasks appear after Agent health reads your agent's runs.",
      },
    },
  },
  {
    // components/fixes/v2/FixesList.tsx: in the tool's order, biggest effect first.
    tool: "list_fixes",
    config: {
      rows: "fixes",
      rowKey: "id",
      title: "title",
      noun: { one: "fix", many: "fixes" },
      columns: [
        { key: "title", label: "Fix", format: "entity", noun: "fix" },
        { key: "kindLabel", label: "Kind", width: "10rem", hiddenBelow: "md" },
        { key: "effect.value", label: "Effect", width: "8rem" },
        {
          key: "evidence.strength",
          label: "Evidence",
          format: "badge",
          width: "6rem",
          tones: EVIDENCE_TONES,
          labels: EVIDENCE_LABELS,
        },
        {
          key: "status",
          label: "Status",
          format: "badge",
          width: "5.5rem",
          tones: { open: "neutral", applied: "success" },
          labels: { open: "Open", applied: "Applied" },
        },
      ],
      search: ["title", "why", "kindLabel"],
      filters: [
        { key: "kindLabel", label: "Kind of fix", kind: "values" },
        {
          key: "evidence.strength",
          label: "Evidence",
          kind: "values",
          badgeLabels: EVIDENCE_LABELS,
        },
        {
          key: "status",
          label: "Status",
          kind: "values",
          badgeLabels: { open: "Open", applied: "Applied" },
        },
      ],
      detail: { tool: "get_fix", args: { fixId: "id" } },
      empty: {
        title: "No fixes yet",
        description:
          "Fixes appear when Agent health finds an issue with a clear change, or when your tasks show steps to merge or retire.",
      },
    },
  },
  {
    // Agent health's issues (components/console/health/v2/issue-list-parts.tsx), worst first as the tool orders them.
    // No detail: an insight's own tool is get_fix, which fails for one with no fix yet.
    tool: "list_insights",
    config: {
      rows: "insights",
      rowKey: "id",
      title: "title",
      noun: { one: "issue", many: "issues" },
      columns: [
        { key: "title", label: "Issue", format: "entity", noun: "issue" },
        {
          key: "status",
          label: "Status",
          format: "badge",
          width: "6rem",
          tones: { open: "warning", resolved: "success" },
          labels: { open: "Open", resolved: "Resolved" },
        },
        { key: "figure.display", label: "Measure", width: "6rem", align: "right" },
        { key: "n", label: "Seen in", format: "number", width: "5.5rem", hiddenBelow: "sm" },
        { key: "lastSeenAt", label: "Last seen", format: "date", width: "7rem", hiddenBelow: "sm" },
      ],
      search: ["title", "claim", "whatToDo"],
      filters: [
        { key: "kind", label: "Kind", kind: "values" },
        {
          key: "status",
          label: "Status",
          kind: "values",
          badgeLabels: { open: "Open", resolved: "Resolved" },
        },
      ],
      empty: { title: "No issues", description: "Nothing stands out in the latest reading." },
      // The tool returns every issue; Agent health lists one row per kind of issue, most points first
      // (components/console/health/v2/issue-list-parts.tsx: issue, status, if fixed, measure). The server sends
      // those rows for the view, so the list is the page's.
      fromView: {
        kind: "health_issue_rows",
        rows: "rows",
        rowKey: "key",
        title: "title",
        columns: [
          { key: "title", label: "Issue", format: "entity", noun: "issue" },
          { key: "about", label: "About", hiddenBelow: "sm" },
          {
            key: "tone",
            label: "Status",
            format: "status",
            width: "7rem",
            tones: ISSUE_TONES,
            labels: ISSUE_TONE_LABELS,
          },
          { key: "points", label: "If fixed", format: "points", width: "5.5rem" },
          { key: "figure.display", label: "Measure", width: "6rem", align: "right" },
        ],
        search: ["title", "about"],
        filters: [{ key: "tone", label: "Status", kind: "values", badgeLabels: ISSUE_TONE_LABELS }],
      },
    },
  },
  {
    // components/catalog/v2/SkillsCatalog.tsx: recently updated first. Pages by offset, which the
    // list does not drive: a cut list says so and asks for narrower filters.
    tool: "list_skills",
    config: {
      rows: "skills",
      rowKey: "id",
      title: "name",
      noun: { one: "skill", many: "skills" },
      columns: [
        { key: "name", label: "Name", format: "entity", noun: "skill" },
        {
          key: "status",
          label: "Status",
          format: "badge",
          width: "6.5rem",
          tones: SKILL_TONES,
          labels: SKILL_LABELS,
        },
        { key: "description", label: "Description", hiddenBelow: "md" },
        { key: "version", label: "Version", format: "number", width: "5rem", hiddenBelow: "sm" },
        { key: "updatedAt", label: "Updated", format: "date", width: "7rem" },
      ],
      search: ["name", "description"],
      filters: [{ key: "status", label: "Status", kind: "values", badgeLabels: SKILL_LABELS }],
      defaultSort: { key: "updatedAt", direction: "desc" },
      // list_skills' `sort` (with `direction`): by runs it has no column here, so no header is marked.
      sortArg: {
        name: { key: "name", direction: "asc" },
        updated: { key: "updatedAt", direction: "desc" },
      },
      detail: { tool: "get_skill", args: { skillId: "id" } },
      empty: {
        title: "No skills yet",
        description:
          "A skill is a set of instructions your agent can find and follow when a request calls for it.",
      },
    },
  },
  {
    // components/console/catalog/agent-config/ConfigPages.tsx (PromptsCatalog): newest change first.
    tool: "list_prompts",
    config: {
      rows: "prompts",
      rowKey: "id",
      title: "name",
      noun: { one: "prompt", many: "prompts" },
      columns: [
        { key: "name", label: "Name" },
        {
          key: "status",
          label: "Status",
          format: "badge",
          width: "6.5rem",
          tones: SKILL_TONES,
          labels: SKILL_LABELS,
        },
        { key: "preview", label: "Text", hiddenBelow: "md" },
        { key: "version", label: "Version", format: "number", width: "5rem", hiddenBelow: "sm" },
        { key: "updatedAt", label: "Changed", format: "date", width: "7rem" },
      ],
      search: ["name", "description", "preview"],
      filters: [{ key: "status", label: "Status", kind: "values", badgeLabels: SKILL_LABELS }],
      defaultSort: { key: "updatedAt", direction: "desc" },
      detail: { tool: "get_prompt", args: { promptId: "id" } },
      empty: {
        title: "No prompts yet",
        description:
          "A prompt is the instructions your agent sends the model. Keep it in Ratel and your agent fetches it through the SDK.",
      },
    },
  },
  {
    // components/console/catalog/agent-config/ConfigPages.tsx (ModelsCatalog): newest change first.
    tool: "list_models",
    config: {
      rows: "models",
      rowKey: "id",
      title: "name",
      noun: { one: "model", many: "models" },
      columns: [
        { key: "name", label: "Name" },
        {
          key: "status",
          label: "Status",
          format: "badge",
          width: "6.5rem",
          tones: SKILL_TONES,
          labels: SKILL_LABELS,
        },
        { key: "model", label: "Model" },
        { key: "provider", label: "Provider", hiddenBelow: "md" },
        { key: "version", label: "Version", format: "number", width: "5rem", hiddenBelow: "sm" },
        { key: "updatedAt", label: "Changed", format: "date", width: "7rem" },
      ],
      search: ["name", "description", "provider", "model"],
      filters: [{ key: "status", label: "Status", kind: "values", badgeLabels: SKILL_LABELS }],
      defaultSort: { key: "updatedAt", direction: "desc" },
      detail: { tool: "get_model", args: { modelId: "id" } },
      empty: {
        title: "No models yet",
        description:
          "A model is the provider, model id and settings your agent calls with. Keep it in Ratel and your agent fetches it through the SDK.",
      },
    },
  },
  {
    // The Ship page (components/lineage/ShipmentsTable.tsx), newest first. No detail: get_lineage
    // needs a fixed kind a binding cannot pass, and answers a pointer, not the shipment.
    tool: "list_shipments",
    config: {
      rows: "shipments",
      rowKey: "id",
      title: "title",
      noun: { one: "shipped change", many: "shipped changes" },
      columns: [
        { key: "title", label: "Change" },
        { key: "source.label", label: "From", hiddenBelow: "sm" },
        { key: "shippedAt", label: "Shipped", format: "date", width: "7rem" },
      ],
      search: ["title", "source.label"],
      defaultSort: { key: "shippedAt", direction: "desc" },
      empty: {
        title: "Nothing shipped yet",
        description:
          "A fix you apply or mark as shipped shows up here, linked to the fix it came from.",
      },
    },
  },
  {
    // Settings › Developer (components/settings/v2/SdkEventsTable.tsx), newest first. Only the
    // default view: rejects and drops come back under other keys, and read as this empty state.
    tool: "list_sdk_events",
    config: {
      rows: "events",
      rowKey: "identifier",
      title: "label",
      noun: { one: "event", many: "events" },
      columns: [
        { key: "label", label: "Event", width: "8rem" },
        { key: "subject", label: "About", content: true },
        { key: "source", label: "Source", hiddenBelow: "md" },
        {
          key: "durationMs",
          label: "Duration",
          format: "duration",
          width: "6rem",
          hiddenBelow: "sm",
        },
        { key: "at", label: "Time", format: "date", width: "7rem" },
      ],
      search: ["label", "subject", "source", "identifier", "traceId"],
      filters: [
        { key: "label", label: "Event", kind: "values" },
        { key: "source", label: "Source", kind: "values" },
      ],
      defaultSort: { key: "at", direction: "desc" },
      detail: { tool: "get_sdk_event", args: { identifier: "identifier" } },
      empty: {
        title: "No SDK events in this window",
        description:
          "Try a longer window. Dropped and rejected events (view rejects or drops) are in the tool's text answer.",
      },
    },
  },
  {
    // Traces › Logs (components/traces/v2/LogsView.tsx), newest first, cursor-paged. No get_log;
    // the body the console shows in its panel is a column here.
    tool: "list_logs",
    config: {
      rows: "logs",
      rowKey: "id",
      title: "label",
      noun: { one: "log", many: "logs" },
      columns: [
        { key: "occurredAt", label: "Time", format: "date", width: "7rem" },
        { key: "label", label: "Log", width: "10rem" },
        { key: "body", label: "Body", content: true, hiddenBelow: "md" },
        { key: "experimentName", label: "Experiment", width: "7rem", hiddenBelow: "sm" },
        { key: "serviceName", label: "Service", width: "8rem", hiddenBelow: "sm" },
        { key: "traceId", label: "Run", format: "id", width: "8.5rem", sortable: false },
      ],
      search: ["label", "eventName", "body", "traceId", "serviceName"],
      filters: [
        { key: "label", label: "Log", kind: "values" },
        { key: "experimentName", label: "Experiment", kind: "values" },
        { key: "serviceName", label: "Service", kind: "values" },
      ],
      defaultSort: { key: "occurredAt", direction: "desc" },
      cursor: { next: "nextCursor", param: "cursor" },
      empty: {
        title: "No logs in this window",
        description:
          "Ratel SDK records, like experiment results and delayed outcomes, show up here as they arrive.",
      },
    },
  },
  {
    // The organization's projects (components/org/v2/ProjectsList.tsx), oldest first.
    tool: "list_projects",
    config: {
      rows: "projects",
      rowKey: "id",
      title: "name",
      noun: { one: "project", many: "projects" },
      columns: [
        { key: "name", label: "Project" },
        { key: "slug", label: "Service name", hiddenBelow: "sm" },
        { key: "createdAt", label: "Created", format: "date", width: "7rem" },
      ],
      search: ["name", "slug"],
      defaultSort: { key: "createdAt", direction: "asc" },
      detail: { tool: "get_project_overview", args: { projectId: "id" } },
      empty: {
        title: "No projects yet",
        description: "Create the first project to get an API key and start collecting traces.",
      },
    },
  },
  {
    // Traces › Spans grouped (components/traces/v2/SpansView.tsx), most spans first. A row has no
    // detail tool: in the console it filters the spans.
    tool: "list_span_groups",
    config: {
      rows: "operations",
      rowKey: "key",
      title: "key",
      noun: { one: "group", many: "groups" },
      columns: [
        { key: "key", label: "Name" },
        { key: "count", label: "Spans", format: "number", width: "6rem" },
        { key: "errorRate", label: "Failed", format: "percent", width: "5.5rem" },
        {
          key: "p50DurationMs",
          label: "Median",
          format: "duration",
          width: "6rem",
          hiddenBelow: "sm",
        },
        { key: "p95DurationMs", label: "p95", format: "duration", width: "6rem" },
        {
          key: "totalTokens",
          label: "Tokens",
          format: "number",
          width: "6.5rem",
          hiddenBelow: "md",
        },
        { key: "costUsd", label: "Cost", format: "currency", width: "6rem", hiddenBelow: "sm" },
      ],
      search: ["key"],
      defaultSort: { key: "count", direction: "desc" },
      empty: { title: "No spans in this window", description: "Try a wider window." },
    },
  },
  {
    // The Tools catalog (components/catalog/v2/ToolsCatalog.tsx), as its usage half: most calls first.
    tool: "list_invoked_tools",
    config: {
      rows: "tools",
      rowKey: "name",
      title: "name",
      noun: { one: "tool", many: "tools" },
      columns: [
        { key: "name", label: "Name", format: "entity", noun: "tool" },
        { key: "calls", label: "Calls", format: "bar", width: "9rem" },
        { key: "tokens", label: "Tokens", format: "number", width: "7rem", hiddenBelow: "sm" },
        { key: "costUsd", label: "Cost", format: "currency", width: "6rem" },
        { key: "lastSeenAt", label: "Last seen", format: "date", width: "7rem", hiddenBelow: "sm" },
      ],
      search: ["name"],
      defaultSort: { key: "calls", direction: "desc" },
      empty: {
        title: "No tools yet",
        description: "Tools show up here once your agent calls them.",
      },
    },
  },
  {
    // The Tools catalog's synced half: what each runtime declares, most calls first.
    tool: "list_declared_tools",
    config: {
      rows: "tools",
      rowKey: "toolId",
      title: "name",
      noun: { one: "tool", many: "tools" },
      columns: [
        { key: "name", label: "Name", format: "entity", noun: "tool" },
        { key: "description", label: "Description", hiddenBelow: "md" },
        { key: "calls", label: "Calls", format: "number", width: "5.5rem" },
        { key: "lastUsedAt", label: "Last seen", format: "date", width: "7rem", hiddenBelow: "sm" },
        { key: "sourceId", label: "Source", width: "8rem", hiddenBelow: "sm" },
        {
          key: "sourceStatus",
          label: "Sync",
          format: "badge",
          width: "5.5rem",
          tones: { fresh: "success", stale: "warning", inactive: "neutral" },
          labels: SYNC_LABELS,
        },
      ],
      search: ["name", "description", "sourceId"],
      filters: [
        { key: "sourceId", label: "Source", kind: "values" },
        { key: "sourceStatus", label: "Sync", kind: "values", badgeLabels: SYNC_LABELS },
        {
          key: "hasDescription",
          label: "Description",
          kind: "values",
          badgeLabels: { true: "Described", false: "Missing" },
        },
      ],
      defaultSort: { key: "calls", direction: "desc" },
      empty: {
        title: "No tools yet",
        description: "Tools show up here once your runtime registers them.",
      },
    },
  },
  // Custom monitoring (RTL-213): the console's Scorers, Alerts and Dashboards pages.
  {
    tool: "list_scorers",
    config: {
      rows: "scorers",
      rowKey: "id",
      title: "name",
      noun: { one: "scorer", many: "scorers" },
      columns: [
        { key: "name", label: "Scorer" },
        {
          key: "kind",
          label: "Kind",
          format: "badge",
          width: "6rem",
          labels: { check: "Check", judge: "Judged" },
        },
        { key: "summary", label: "Checks", hiddenBelow: "md" },
        { key: "traces", label: "Traces", width: "9rem", hiddenBelow: "lg" },
        { key: "result", label: "Last 7 days", width: "12rem" },
        {
          key: "status",
          label: "Status",
          format: "badge",
          width: "5rem",
          tones: SWITCH_TONES,
          labels: SWITCH_LABELS,
        },
      ],
      search: ["name", "summary"],
      filters: [
        {
          key: "kind",
          label: "Kind",
          kind: "values",
          badgeLabels: { check: "Check", judge: "Judged" },
        },
        { key: "status", label: "Status", kind: "values", badgeLabels: SWITCH_LABELS },
      ],
      detail: { tool: "get_scorer", args: { scorerId: "id" } },
      empty: {
        title: "No scorers yet",
        description:
          "Ask the agent to create one: a check of each trace, or a question to a judge.",
      },
    },
  },
  {
    tool: "list_agent_threads",
    config: {
      rows: "threads",
      rowKey: "id",
      title: "title",
      noun: { one: "thread", many: "threads" },
      columns: [
        {
          key: "status",
          label: "State",
          format: "badge",
          width: "8rem",
          tones: THREAD_TONES,
          labels: THREAD_LABELS,
        },
        { key: "title", label: "Thread" },
        { key: "lastMessageAt", label: "Last message", format: "relative", width: "8rem" },
      ],
      search: ["title"],
      filters: [{ key: "status", label: "State", kind: "values" }],
      detail: { tool: "get_agent_thread", args: { threadId: "id" } },
      empty: {
        title: "No thread yet",
        description: "Send the project agent a message: it answers with the project's data.",
      },
    },
  },
  {
    tool: "list_agent_routines",
    config: {
      rows: "routines",
      rowKey: "id",
      title: "name",
      noun: { one: "routine", many: "routines" },
      // components/console/agent/AgentRoutines.tsx: name, on or paused, origin, schedule, next run.
      columns: [
        {
          key: "state",
          label: "State",
          format: "badge",
          width: "7rem",
          tones: ROUTINE_TONES,
          labels: ROUTINE_LABELS,
        },
        { key: "name", label: "Routine" },
        {
          key: "kind",
          label: "Runs",
          format: "badge",
          width: "8rem",
          labels: { periodic: "On a schedule", triggered: "On events", manual: "By hand" },
        },
        { key: "schedule", label: "Schedule", width: "9rem", hiddenBelow: "md", optional: true },
        {
          key: "origin",
          label: "Origin",
          format: "badge",
          width: "7rem",
          labels: { system: "System", agent: "Agent", user: "Member" },
          hiddenBelow: "sm",
        },
        { key: "nextRunAt", label: "Next run", format: "relative", width: "8rem", optional: true },
      ],
      search: ["name", "description"],
      filters: [
        { key: "state", label: "State", kind: "values", badgeLabels: ROUTINE_LABELS },
        { key: "origin", label: "Origin", kind: "values" },
      ],
      empty: {
        title: "No routine yet",
        description:
          "Ask the project agent for one: “check every Monday that the error rate is under 2%”.",
      },
    },
  },
  {
    tool: "list_agent_memory",
    config: {
      rows: "items",
      rowKey: "id",
      title: "content",
      noun: { one: "memory item", many: "memory items" },
      // components/console/agent/AgentMemory.tsx: content, scope, source, confidence, author, end.
      columns: [
        {
          key: "scope",
          label: "Scope",
          format: "badge",
          width: "6rem",
          tones: MEMORY_SCOPE_TONES,
          labels: MEMORY_SCOPE_LABELS,
        },
        { key: "content", label: "Memory" },
        {
          key: "source",
          label: "Source",
          format: "badge",
          width: "6rem",
          labels: MEMORY_SOURCE_LABELS,
        },
        { key: "confidence", label: "Conf.", format: "percent", width: "4.5rem" },
        { key: "author", label: "Author", width: "6.5rem" },
        // The day it stops counting; a dash when it has no end.
        { key: "expiresOn", label: "Until", format: "date", width: "6.5rem" },
      ],
      search: ["content", "author"],
      filters: [
        { key: "scope", label: "Scope", kind: "values", badgeLabels: MEMORY_SCOPE_LABELS },
        { key: "source", label: "Source", kind: "values", badgeLabels: MEMORY_SOURCE_LABELS },
      ],
      empty: {
        title: "Nothing remembered yet",
        description:
          "Reject a card with feedback, or tell the agent a fact with save_agent_memory: its runs follow what it remembers.",
      },
    },
  },
  {
    tool: "list_agent_routine_runs",
    config: {
      rows: "runs",
      rowKey: "id",
      title: "createdAt",
      noun: { one: "run", many: "runs" },
      // The Routines section's run history: started, by, status, cost, cards, trace.
      columns: [
        {
          key: "status",
          label: "Status",
          format: "badge",
          width: "8rem",
          tones: ROUTINE_RUN_TONES,
          labels: ROUTINE_RUN_LABELS,
        },
        { key: "createdAt", label: "Started", format: "relative", width: "8rem" },
        {
          key: "trigger",
          label: "By",
          format: "badge",
          width: "7rem",
          labels: { schedule: "Schedule", manual: "A member", event: "Events" },
        },
        { key: "costUsd", label: "Cost", format: "currency", align: "right", width: "6rem" },
        { key: "cards", label: "Cards", format: "number", align: "right", width: "5rem" },
        { key: "traceId", label: "Trace", format: "id", width: "8rem", optional: true },
      ],
      filters: [
        { key: "status", label: "Status", kind: "values", badgeLabels: ROUTINE_RUN_LABELS },
      ],
      defaultSort: { key: "createdAt", direction: "desc" },
      empty: { title: "No run yet", description: "run_agent_routine starts one now." },
    },
  },
  {
    tool: "list_alerts",
    config: {
      rows: "alerts",
      rowKey: "id",
      title: "name",
      noun: { one: "alert", many: "alerts" },
      columns: [
        { key: "status", label: "State", format: "badge", width: "8rem", tones: ALERT_TONES },
        { key: "name", label: "Alert" },
        { key: "condition", label: "Condition", hiddenBelow: "md" },
        { key: "lastValueText", label: "Last value", width: "7rem" },
        {
          key: "stateChangedAt",
          label: "Changed",
          format: "relative",
          width: "7rem",
          hiddenBelow: "sm",
        },
      ],
      search: ["name", "condition"],
      filters: [{ key: "status", label: "State", kind: "values" }],
      detail: { tool: "get_alert", args: { alertId: "id" } },
      empty: {
        title: "No alerts yet",
        description: "Ask the agent to watch a metric: it compares one number with a threshold.",
      },
    },
  },
  {
    tool: "list_alert_destinations",
    config: {
      rows: "destinations",
      rowKey: "id",
      title: "name",
      noun: { one: "destination", many: "destinations" },
      columns: [
        { key: "name", label: "Destination" },
        {
          key: "kind",
          label: "Kind",
          format: "badge",
          width: "9rem",
          labels: { webhook: "Webhook", slack_channel: "Slack channel" },
        },
        { key: "warning", label: "Problem", hiddenBelow: "sm" },
      ],
      search: ["name"],
      empty: {
        title: "No destinations yet",
        description: "Ask the agent to add a Slack channel or an incoming webhook.",
      },
    },
  },
  {
    tool: "list_slack_channels",
    config: {
      rows: "channels",
      rowKey: "id",
      title: "name",
      noun: { one: "channel", many: "channels" },
      columns: [
        { key: "name", label: "Channel" },
        { key: "id", label: "ID", format: "id", width: "9rem" },
        {
          key: "isPrivate",
          label: "Access",
          format: "badge",
          width: "7rem",
          labels: { true: "Private", false: "Public" },
        },
      ],
      search: ["name", "id"],
      filters: [{ key: "isPrivate", label: "Private", kind: "flag" }],
      empty: {
        title: "No channels",
        description:
          "An organization admin connects Slack in Settings, Notifications; its channels are listed here.",
      },
    },
  },
  {
    tool: "get_location_attributes",
    config: {
      rows: "rows",
      rowKey: "key",
      title: "holds",
      noun: { one: "location attribute", many: "location attributes" },
      columns: [
        { key: "holds", label: "Holds" },
        { key: "attribute", label: "Span attribute" },
        {
          key: "source",
          label: "Source",
          format: "badge",
          width: "6rem",
          labels: { default: "Default", custom: "Changed" },
          tones: { default: "neutral", custom: "info" },
        },
      ],
      empty: { title: "No location attributes" },
    },
  },
  {
    tool: "get_attribute_mapping",
    config: {
      rows: "rows",
      rowKey: "id",
      title: "key",
      noun: { one: "attribute key", many: "attribute keys" },
      columns: [
        { key: "order", label: "Order", format: "number", width: "5rem" },
        { key: "key", label: "Span attribute" },
        { key: "holds", label: "Holds" },
        {
          key: "state",
          label: "State",
          format: "badge",
          width: "7rem",
          labels: { active: "Active", preview: "Preview" },
          tones: { active: "success", preview: "info" },
        },
        { key: "traces", label: "Traces", format: "number", width: "6rem", optional: true },
        { key: "share", label: "Share", format: "percent", width: "6rem", optional: true },
      ],
      empty: {
        title: "No attribute mapping",
        description: "Ratel reads the standard keys.",
      },
    },
  },
  {
    tool: "list_trace_properties",
    config: {
      rows: "rows",
      rowKey: "name",
      title: "name",
      noun: { one: "trace property", many: "trace properties" },
      columns: [
        { key: "name", label: "Property" },
        {
          key: "source",
          label: "Source",
          format: "badge",
          width: "6rem",
          labels: { standard: "Standard", user: "Your own" },
          tones: { standard: "info", user: "neutral" },
        },
        {
          key: "state",
          label: "State",
          format: "badge",
          width: "7rem",
          labels: { indexed: "Indexed", detected: "Detected" },
          tones: { indexed: "success", detected: "neutral" },
        },
        {
          key: "lastSeenAt",
          label: "Last seen",
          format: "relative",
          width: "7rem",
          hiddenBelow: "sm",
        },
      ],
      search: ["name"],
      filters: [
        {
          key: "state",
          label: "State",
          kind: "values",
          badgeLabels: { indexed: "Indexed", detected: "Detected" },
        },
      ],
      allowance: { key: "indexing", label: "Your own, indexed" },
      empty: {
        title: "No trace properties yet",
        description: "Keys show up here once the project's traces arrive.",
      },
    },
  },
  {
    tool: "list_dashboards",
    config: {
      rows: "dashboards",
      rowKey: "id",
      title: "name",
      noun: { one: "dashboard", many: "dashboards" },
      columns: [
        { key: "name", label: "Dashboard" },
        { key: "widgetCount", label: "Widgets", format: "number", width: "6rem" },
        { key: "updatedBy", label: "Changed by", hiddenBelow: "sm" },
        { key: "updatedAt", label: "Changed", format: "relative", width: "7rem" },
      ],
      search: ["name"],
      empty: {
        title: "No dashboards yet",
        description: "Ask the agent to make one from a description of what it shows.",
      },
    },
  },
  // Evals (components/console/evals): the Evals and Datasets pages, the run list, the cases.
  {
    tool: "evals_list",
    config: {
      rows: "evals",
      rowKey: "evalId",
      title: "name",
      noun: { one: "eval", many: "evals" },
      columns: [
        { key: "name", label: "Name" },
        { key: "cases", label: "Cases", format: "number", width: "5.5rem" },
        { key: "trials", label: "Trials", format: "number", width: "5rem", hiddenBelow: "sm" },
        { key: "sandboxName", label: "Sandbox", width: "9rem", hiddenBelow: "md" },
        { key: "version", label: "Version", format: "number", width: "5rem", hiddenBelow: "sm" },
      ],
      search: ["name", "sandboxName", "taskId"],
      filters: [{ key: "sandboxName", label: "Sandbox", kind: "values" }],
      defaultSort: { key: "name", direction: "asc" },
      detail: { tool: "evals_get", args: { eval: "evalId" } },
      empty: {
        title: "No eval yet",
        description:
          "Ask the agent to create one with evals_create, or to save a trace turn as a case.",
      },
    },
  },
  {
    tool: "evals_list_datasets",
    config: {
      rows: "datasets",
      rowKey: "datasetId",
      title: "name",
      noun: { one: "dataset", many: "datasets" },
      // components/console/evals/DatasetsList.tsx: name, kind, cases or query, updated.
      columns: [
        { key: "name", label: "Name" },
        { key: "kind", label: "Kind", format: "badge", width: "9rem", labels: DATASET_KINDS },
        { key: "rows", label: "Cases", format: "number", width: "5.5rem" },
        { key: "query", label: "Query", hiddenBelow: "md" },
        { key: "updatedAt", label: "Updated", format: "relative", width: "7rem" },
      ],
      search: ["name", "query"],
      filters: [{ key: "kind", label: "Kind", kind: "values", badgeLabels: DATASET_KINDS }],
      defaultSort: { key: "updatedAt", direction: "desc" },
      detail: { tool: "evals_get_dataset", args: { dataset: "datasetId" } },
      empty: {
        title: "No dataset yet",
        description: "Ask the agent to create one with evals_create_dataset.",
      },
    },
  },
  {
    // Newest first, as the tool returns them. A run opens in its own view (evals_get_run).
    tool: "evals_list_runs",
    config: {
      rows: "runs",
      rowKey: "runId",
      title: "createdAt",
      noun: { one: "eval run", many: "eval runs" },
      columns: [
        {
          key: "state",
          label: "State",
          format: "status",
          width: "7rem",
          tones: RUN_STATE_TONES,
          labels: RUN_STATE_LABELS,
        },
        { key: "createdAt", label: "Started", format: "relative", width: "8rem" },
        { key: "sandboxName", label: "Sandbox", hiddenBelow: "sm" },
        { key: "counts.pass", label: "Pass", format: "number", width: "4.5rem" },
        { key: "counts.fail", label: "Fail", format: "number", width: "4.5rem" },
        {
          key: "counts.invalid",
          label: "Invalid",
          format: "number",
          width: "5rem",
          hiddenBelow: "sm",
        },
        {
          key: "baseline",
          label: "Baseline",
          format: "badge",
          width: "6rem",
          tones: { true: "accent", false: "neutral" },
          labels: { true: "Baseline", false: "No" },
        },
      ],
      search: ["sandboxName", "runId", "evalId"],
      filters: [
        { key: "state", label: "State", kind: "values", badgeLabels: RUN_STATE_LABELS },
        { key: "baseline", label: "Baseline", kind: "flag" },
      ],
      defaultSort: { key: "createdAt", direction: "desc" },
      empty: {
        title: "No eval run yet",
        description: "Ask the agent to start one with evals_start_run.",
      },
    },
  },
  {
    tool: "evals_list_cases",
    config: {
      rows: "cases",
      rowKey: "caseId",
      title: "name",
      noun: { one: "case", many: "cases" },
      columns: [
        { key: "name", label: "Case" },
        { key: "labels", label: "Labels", format: "tools", sortable: false, hiddenBelow: "sm" },
        { key: "version", label: "Version", format: "number", width: "5rem" },
        { key: "createdAt", label: "Created", format: "relative", width: "7rem" },
      ],
      search: ["name", "caseId"],
      defaultSort: { key: "createdAt", direction: "desc" },
      detail: { tool: "evals_get_case", args: { caseId: "caseId" } },
      empty: {
        title: "No case yet",
        description: "Ask the agent to add one with evals_create_case, from a trace turn or typed.",
      },
    },
  },
  {
    // The scorer library: the project's, the pre-defined, and those an eval holds.
    // No detail: a library entry has no read tool of its own.
    tool: "evals_list_scorers",
    config: {
      rows: "scorers",
      rowKey: "id",
      title: "name",
      noun: { one: "scorer", many: "scorers" },
      columns: [
        { key: "name", label: "Scorer" },
        {
          key: "source",
          label: "From",
          format: "badge",
          width: "7rem",
          labels: SCORER_SOURCE_LABELS,
        },
        {
          key: "kind",
          label: "Kind",
          format: "badge",
          width: "6rem",
          labels: { check: "Check", judge: "Judged", preset: "Preset" },
        },
        {
          key: "usable",
          label: "In a trial",
          format: "badge",
          width: "7rem",
          tones: { true: "success", false: "warning" },
          labels: { true: "Runs", false: "Cannot run" },
        },
        { key: "why", label: "Why not", hiddenBelow: "md" },
      ],
      search: ["name", "description", "evalName"],
      filters: [
        { key: "source", label: "From", kind: "values", badgeLabels: SCORER_SOURCE_LABELS },
        { key: "usable", label: "Runs in a trial", kind: "flag" },
      ],
      empty: {
        title: "No scorer",
        description: "The pre-defined scorers are always here; this list is empty only on error.",
      },
    },
  },
  {
    // components/console/sandboxes/SandboxesList.tsx: one row per sandbox; opening one reads
    // its newest ready version.
    tool: "sandbox_list",
    config: {
      rows: "sandboxes",
      rowKey: "name",
      title: "name",
      noun: { one: "sandbox", many: "sandboxes" },
      columns: [
        { key: "name", label: "Name" },
        {
          key: "versions.0.status",
          label: "Newest version",
          format: "badge",
          width: "8rem",
          tones: VERSION_STATUS_TONES,
          labels: VERSION_STATUS_LABELS,
        },
        // The console's name of the version (`version-label.ts`): its pull request or branch.
        // Only with the `sandboxVersionSource` switch: left out when no row has a label.
        { key: "versions.0.label", label: "Version", width: "16rem", optional: true },
        { key: "versions.0.commit", label: "Commit", format: "id", width: "8rem" },
        { key: "versions.0.createdAt", label: "Last push", format: "relative", width: "7rem" },
        {
          key: "versionCount",
          label: "Versions",
          format: "number",
          width: "5.5rem",
          hiddenBelow: "sm",
        },
      ],
      search: ["name"],
      // The newest ready version, else the newest: a sandbox with no ready version still opens.
      detail: { tool: "sandbox_get_version", args: { versionId: "versionId" } },
      empty: {
        title: "No sandbox yet",
        description: "Push an agent image with `ratel push`: it shows up here.",
      },
    },
  },
];

const view: ViewBindings<ListBinding> = {
  // React DOM (177 KB) plus the DS Panel and Filter menu (base-ui Dialog, Menu,
  // Tooltip and floating-ui, ~150 KB) do not fit the default 490 KB, and both
  // stay (decided on RW-6). Like the default, this is our own guard against
  // size regressions, not a host limit.
  // +70 KB since RW-26: Geist and Geist Mono, inlined in every view (~62 KB of base64).
  // +20 KB since RW-42: views compile the console's own app/globals.css (one stylesheet), ~17 KB more CSS.
  // +15 KB since RTL-904: the evals and sandbox bindings, list and detail (its Panel reads the detail ones), ~10 KB.
  // +10 KB since 0.12.0: the agent lists and project profile detail (#557, #571) add ~5 KB of
  // bindings, and the semantic color tokens and light theme (#562, #563) ~3 KB more CSS.
  budgetKb: 655,
  title: "List",
  description: "A filterable, sortable list of Ratel records; a row opens its detail.",
  bindings: listBindings,
};

export default view;
