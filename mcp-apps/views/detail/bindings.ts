import type { McpAppBinding } from "@/lib/mcp/apps/types";
import type { DetailConfig } from "../../shell/config";
import type { ViewBindings } from "../../shell/types";
import {
  ALERT_TONES,
  DATASET_KINDS,
  EVIDENCE_LABELS,
  EVIDENCE_TONES,
  SKILL_LABELS,
  SKILL_TONES,
  SWITCH_LABELS,
  SWITCH_TONES,
  TASK_LABELS,
  TASK_TONES,
  THREAD_LABELS,
  THREAD_TONES,
  VERSION_STATUS_LABELS,
  VERSION_STATUS_TONES,
} from "../list/bindings";

export type DetailBinding = McpAppBinding & { config: DetailConfig };

const EVENT_TONES = { ok: "success", alerting: "danger", no_data: "neutral" } as const;
const EVENT_LABELS = { ok: "OK", alerting: "Alerting", no_data: "No data" };

/** A trial's result and a scorer's status in it (lib/views/evals/domain/score.ts). */
const TRIAL_RESULT_TONES = {
  pass: "success",
  fail: "danger",
  invalid: "warning",
  not_scored: "neutral",
} as const;
const TRIAL_RESULT_LABELS = {
  pass: "Pass",
  fail: "Fail",
  invalid: "Invalid",
  not_scored: "Not scored",
};
/** An onboarding step's state (lib/console/onboarding/flow/steps.ts). */
const ONBOARDING_STATE_TONES = {
  done: "success",
  running: "info",
  todo: "warning",
  skipped: "neutral",
} as const;
const ONBOARDING_STATE_LABELS = {
  done: "Done",
  running: "Running",
  todo: "To do",
  skipped: "Skipped",
};
const SCORER_KINDS = { check: "Check", judge: "Judged", preset: "Preset" };
/** A sandbox run's status as the API says it (lib/views/sandboxes/domain/run.ts apiStatus). */
const SANDBOX_RUN_TONES = {
  queued: "neutral",
  running: "info",
  completed: "success",
  failed: "danger",
} as const;
const SANDBOX_RUN_LABELS = {
  queued: "Queued",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
};

/**
 * One entity: its key facts, then sections. The list view's Panel renders a
 * row's detail tool with these same bindings. get_trace keeps its config here
 * for that Panel, but opens in its own view (views/trace: the console's
 * TraceView).
 */
export const detailBindings: DetailBinding[] = [
  {
    tool: "get_trace",
    config: {
      root: "",
      title: "traceId",
      noun: "flow",
      fields: [
        { key: "traceId", label: "Trace", format: "id" },
        { key: "spanCount", label: "Spans", format: "number" },
      ],
      sections: [
        {
          title: "Spans",
          kind: "table",
          key: "spans",
          columns: [
            { key: "name", label: "Span" },
            { key: "toolName", label: "Tool", format: "entity", noun: "tool", hiddenBelow: "md" },
            {
              key: "statusCode",
              label: "Status",
              format: "badge",
              width: "5.5rem",
              tones: { "0": "neutral", "1": "success", "2": "danger" },
              labels: { "0": "Unset", "1": "OK", "2": "Error" },
            },
            { key: "durationMs", label: "Duration", format: "duration", width: "6rem" },
            { key: "costUsd", label: "Cost", format: "currency", width: "6rem", hiddenBelow: "sm" },
          ],
        },
      ],
    },
  },
  {
    tool: "get_intent",
    config: {
      root: "intent",
      title: "name",
      noun: "intent",
      href: "intent.href",
      fields: [
        { key: "description", label: "About", content: true },
        { key: "turns", label: "Turns", format: "number" },
        // components/intents/v2/TopicPanel.tsx prints these three as whole percents.
        { key: "share", label: "Share", format: "whole" },
        { key: "answeredShare", label: "Answered", format: "whole" },
        { key: "sentiment.negativeShare", label: "Negative", format: "whole" },
        { key: "selfCorrections", label: "Self-corrections", format: "number" },
        { key: "askedAgain", label: "Asked again", format: "number" },
      ],
      sections: [
        {
          title: "Tasks",
          kind: "table",
          key: "tasks",
          columns: [
            { key: "name", label: "Task", format: "entity", noun: "task" },
            { key: "turns", label: "Turns", format: "number", width: "5rem" },
            { key: "share", label: "Share", format: "bar", unit: "percent", width: "9rem" },
          ],
        },
        {
          title: "Tools",
          kind: "table",
          key: "tools",
          columns: [
            { key: "id", label: "Tool", format: "entity", noun: "tool" },
            { key: "calls", label: "Calls", format: "number", width: "5rem" },
            { key: "failureShare", label: "Failing", format: "percent", width: "5rem" },
          ],
        },
        { title: "Example asks", kind: "list", key: "exampleAsks" },
      ],
    },
  },
  {
    // components/tasks/TaskView.tsx: its stat row, then steps, issues, fixes and example runs.
    tool: "get_task",
    config: {
      root: "task",
      title: "name",
      noun: "task",
      href: "task.href",
      fields: [
        { key: "description", label: "About" },
        { key: "status", label: "Status", format: "badge", tones: TASK_TONES, labels: TASK_LABELS },
        { key: "statusLine", label: "Reading" },
        { key: "runs", label: "Runs", format: "number" },
        { key: "share", label: "Share of runs", format: "share" },
        { key: "finishRate", label: "Finish rate", format: "share" },
        { key: "medianMs", label: "Typical run", format: "duration" },
        { key: "callsPerRun", label: "Calls per run", format: "number" },
        { key: "correctionsPer100", label: "Self-corrections per 100 turns", format: "per100" },
        { key: "cost", label: "Cost per run", format: "taskCost" },
      ],
      sections: [
        {
          title: "Steps",
          kind: "table",
          key: "steps",
          columns: [
            { key: "label", label: "Step", format: "entity", noun: "tool" },
            { key: "runShare", label: "In runs", format: "share", width: "5.5rem" },
            { key: "failureShare", label: "Failing", format: "share", width: "5rem" },
            {
              key: "medianMs",
              label: "Median",
              format: "duration",
              width: "5.5rem",
              hiddenBelow: "sm",
            },
          ],
        },
        {
          title: "Issues",
          kind: "table",
          key: "issueList",
          columns: [
            { key: "title", label: "Issue", format: "entity", noun: "issue" },
            { key: "figure.display", label: "Measure", width: "5.5rem", align: "right" },
          ],
        },
        {
          title: "Fixes",
          kind: "table",
          key: "fixList",
          columns: [
            { key: "title", label: "Fix", format: "entity", noun: "fix" },
            { key: "kindLabel", label: "Kind", width: "8rem", hiddenBelow: "sm" },
          ],
        },
        {
          title: "Example runs",
          kind: "table",
          key: "exampleRuns",
          columns: [
            {
              key: "why",
              label: "Why",
              format: "badge",
              width: "5rem",
              tones: { failed: "danger", slow: "warning", recent: "neutral" },
              labels: { failed: "Failed", slow: "Slow", recent: "Recent" },
            },
            { key: "ask", label: "Ask", content: true },
            {
              key: "startedAt",
              label: "Started",
              format: "date",
              width: "6.5rem",
              hiddenBelow: "sm",
            },
          ],
        },
      ],
    },
  },
  {
    // The fix panel (components/fixes/v2/FixDetail.tsx): kind, effect, evidence, then where it
    // came from, the change, its issues, experiments and shipments.
    tool: "get_fix",
    config: {
      root: "fix",
      title: "title",
      noun: "fix",
      href: "fix.href",
      fields: [
        { key: "kindLabel", label: "Kind" },
        {
          key: "status",
          label: "Status",
          format: "badge",
          tones: { open: "neutral", applied: "success" },
          labels: { open: "Open", applied: "Applied" },
        },
        { key: "why", label: "Why" },
        { key: "effect.value", label: "Effect" },
        {
          key: "evidence.strength",
          label: "Evidence",
          format: "badge",
          tones: EVIDENCE_TONES,
          labels: EVIDENCE_LABELS,
        },
        { key: "evidence.detail", label: "Based on" },
        { key: "appliedAt", label: "Applied", format: "date" },
      ],
      sections: [
        { title: "Change", kind: "list", key: "change.steps" },
        {
          title: "Where it came from",
          kind: "table",
          key: "chain",
          columns: [
            {
              key: "stage",
              label: "Stage",
              format: "badge",
              width: "6rem",
              labels: {
                monitor: "Monitor",
                insights: "Insights",
                improve: "Improve",
                ship: "Ship",
              },
            },
            { key: "label", label: "Step" },
          ],
        },
        {
          title: "Issues",
          kind: "table",
          key: "issues",
          columns: [
            { key: "title", label: "Issue", format: "entity", noun: "issue" },
            { key: "claim", label: "Claim", hiddenBelow: "sm" },
          ],
        },
        {
          title: "Experiments",
          kind: "table",
          key: "experiments",
          columns: [
            { key: "name", label: "Experiment" },
            {
              key: "status",
              label: "Status",
              format: "badge",
              width: "5.5rem",
              tones: { running: "info", stopped: "neutral" },
              labels: { running: "Running", stopped: "Stopped" },
            },
            { key: "trafficPercent", label: "Traffic %", format: "number", width: "5rem" },
          ],
        },
        {
          title: "Shipments",
          kind: "table",
          key: "shipments",
          columns: [
            { key: "version", label: "Version", format: "number", width: "5rem" },
            { key: "notes", label: "Notes" },
            { key: "shippedAt", label: "Shipped", format: "date", width: "6.5rem" },
          ],
        },
      ],
    },
  },
  {
    // The catalog's item panel (components/catalog/v2/CatalogItemDetail.tsx).
    tool: "get_skill",
    config: {
      root: "skill",
      title: "name",
      noun: "skill",
      fields: [
        { key: "description", label: "Description" },
        { key: "searchableDescription", label: "Searchable description" },
        {
          key: "status",
          label: "Status",
          format: "badge",
          tones: SKILL_TONES,
          labels: SKILL_LABELS,
        },
        { key: "version", label: "Version", format: "number" },
        { key: "model", label: "Model" },
        { key: "updatedAt", label: "Updated", format: "date" },
        { key: "publishedAt", label: "Published", format: "date" },
        { key: "body", label: "Instructions" },
      ],
      sections: [
        { title: "Tools", kind: "list", key: "tools" },
        { title: "Tags", kind: "list", key: "tags" },
      ],
    },
  },
  {
    // The prompt Panel (components/console/catalog/agent-config/ConfigDetail.tsx, PromptDetail).
    tool: "get_prompt",
    config: {
      root: "prompt",
      title: "name",
      fields: [
        { key: "description", label: "What it is for" },
        {
          key: "status",
          label: "Status",
          format: "badge",
          tones: SKILL_TONES,
          labels: SKILL_LABELS,
        },
        { key: "version", label: "Version", format: "number" },
        { key: "updatedAt", label: "Changed", format: "date" },
        { key: "publishedAt", label: "Published", format: "date" },
        { key: "text", label: "Text" },
      ],
      sections: [{ title: "Variables", kind: "list", key: "variables" }],
    },
  },
  {
    // The model Panel (components/console/catalog/agent-config/ConfigDetail.tsx, ModelDetail).
    tool: "get_model",
    config: {
      root: "model",
      title: "name",
      subtitle: "model",
      fields: [
        { key: "description", label: "What it is for" },
        { key: "provider", label: "Provider" },
        { key: "model", label: "Model id" },
        {
          key: "status",
          label: "Status",
          format: "badge",
          tones: SKILL_TONES,
          labels: SKILL_LABELS,
        },
        { key: "version", label: "Version", format: "number" },
        { key: "updatedAt", label: "Changed", format: "date" },
        { key: "publishedAt", label: "Published", format: "date" },
      ],
      sections: [
        {
          title: "Settings",
          kind: "fields",
          key: "settings",
          fields: [
            { key: "temperature", label: "Temperature", format: "number" },
            { key: "topP", label: "Top P", format: "number" },
            { key: "maxOutputTokens", label: "Max output tokens", format: "number" },
          ],
        },
      ],
    },
  },
  {
    // The SDK event panel (components/settings/v2/SdkEventPanel.tsx), in its order. The payload
    // stays in the tool's text answer.
    tool: "get_sdk_event",
    config: {
      root: "event",
      title: "label",
      subtitle: "identifier",
      fields: [
        { key: "error", label: "Error" },
        { key: "type", label: "Type" },
        { key: "subject", label: "About", content: true },
        { key: "source", label: "Source" },
        { key: "identifier", label: "Event ID", format: "id" },
        { key: "traceId", label: "Trace ID", format: "id" },
        { key: "spanId", label: "Span ID", format: "id" },
        { key: "receivedAt", label: "Received", format: "date" },
        { key: "durationMs", label: "Duration", format: "duration" },
        { key: "values.hits", label: "Results", format: "number" },
        { key: "values.topK", label: "Asked for", format: "number" },
        { key: "values.inputTokens", label: "Input tokens", format: "number" },
        { key: "values.outputTokens", label: "Output tokens", format: "number" },
      ],
    },
  },
  {
    // The project's overview header: whether data arrives, and what it holds.
    tool: "get_project_overview",
    config: {
      root: "",
      title: "project.name",
      consolePath: "/project/{project.id}",
      fields: [
        { key: "project.slug", label: "Service name" },
        {
          key: "hasIngestedTelemetry",
          label: "Telemetry",
          format: "badge",
          tones: { true: "success", false: "neutral" },
          labels: { true: "Receiving data", false: "No data yet" },
        },
        { key: "counts.skills", label: "Skills", format: "number" },
        { key: "counts.activeExperiments", label: "Active experiments", format: "number" },
      ],
    },
  },
  {
    tool: "get_scorer",
    config: {
      root: "scorer",
      title: "name",
      href: "scorer.href",
      fields: [
        {
          key: "status",
          label: "Status",
          format: "badge",
          tones: SWITCH_TONES,
          labels: SWITCH_LABELS,
        },
        { key: "summary", label: "Checks" },
        { key: "traces", label: "Takes" },
        { key: "sampleRate", label: "Sample (%)", format: "number" },
        { key: "result", label: "Last 7 days" },
      ],
      sections: [
        {
          title: "By day",
          kind: "table",
          key: "trend",
          columns: [
            { key: "day", label: "Day", format: "date" },
            { key: "scored", label: "Results", format: "number", width: "6rem" },
            { key: "passRate", label: "Pass rate", format: "percent", width: "6rem" },
            { key: "average", label: "Average", format: "number", width: "6rem" },
          ],
        },
        {
          title: "Latest results",
          kind: "table",
          key: "latest",
          columns: [
            { key: "traceId", label: "Trace", format: "id" },
            { key: "result", label: "Result", width: "6rem" },
            { key: "traceStartedAt", label: "Started", format: "relative", width: "8rem" },
          ],
        },
      ],
    },
  },
  {
    tool: "get_agent_thread",
    config: {
      root: "thread",
      title: "title",
      href: "thread.href",
      fields: [
        {
          key: "status",
          label: "State",
          format: "badge",
          tones: THREAD_TONES,
          labels: THREAD_LABELS,
        },
        { key: "lastMessageAt", label: "Last message", format: "relative" },
      ],
      sections: [
        {
          title: "Messages",
          kind: "table",
          key: "messages",
          columns: [
            { key: "author", label: "From", width: "6rem" },
            { key: "text", label: "Message" },
            { key: "createdAt", label: "When", format: "relative", width: "7rem" },
          ],
        },
      ],
    },
  },
  {
    tool: "get_alert",
    config: {
      root: "alert",
      title: "name",
      href: "alert.href",
      fields: [
        { key: "status", label: "State", format: "badge", tones: ALERT_TONES },
        { key: "condition", label: "Condition" },
        { key: "lastValueText", label: "Last value" },
        { key: "stateChangedAt", label: "Changed", format: "relative" },
      ],
      sections: [
        {
          title: "Sends to",
          kind: "table",
          key: "destinations",
          columns: [{ key: "name", label: "Destination" }],
        },
        {
          title: "History",
          kind: "table",
          key: "history",
          columns: [
            { key: "at", label: "When", format: "relative", width: "8rem" },
            {
              key: "to",
              label: "State",
              format: "badge",
              tones: EVENT_TONES,
              labels: EVENT_LABELS,
            },
            { key: "valueText", label: "Value", width: "6rem" },
            { key: "condition", label: "Condition", hiddenBelow: "md" },
            { key: "delivery", label: "Message", width: "6rem" },
          ],
        },
      ],
    },
  },
  // Evals (components/console/evals): an eval, a dataset, a case, a trial.
  {
    tool: "evals_get",
    config: {
      root: "",
      title: "name",
      consolePath: "/project/{projectId}/evals/{evalId}",
      fields: [
        { key: "sandboxName", label: "Sandbox" },
        { key: "version", label: "Version", format: "number" },
        { key: "trials", label: "Trials per case", format: "number" },
        { key: "taskId", label: "Task", format: "id" },
        { key: "params", label: "Params" },
        { key: "runProblem", label: "Cannot run" },
      ],
      sections: [
        {
          title: "Scorers",
          kind: "table",
          key: "scorers",
          columns: [
            { key: "name", label: "Scorer" },
            { key: "kind", label: "Kind", format: "badge", width: "6rem", labels: SCORER_KINDS },
            {
              key: "gating",
              label: "Gating",
              format: "badge",
              width: "6rem",
              tones: { true: "info", false: "neutral" },
              labels: { true: "Gating", false: "Not gating" },
            },
            { key: "question", label: "Question", content: true, hiddenBelow: "md" },
          ],
        },
        {
          title: "Cases",
          kind: "table",
          key: "cases",
          columns: [
            { key: "name", label: "Case" },
            { key: "labels", label: "Labels", format: "tools", hiddenBelow: "sm" },
            { key: "version", label: "Version", format: "number", width: "5rem" },
          ],
        },
      ],
    },
  },
  {
    tool: "evals_get_dataset",
    config: {
      root: "",
      title: "name",
      consolePath: "/project/{projectId}/datasets/{datasetId}",
      fields: [
        { key: "description", label: "About" },
        { key: "query.kind", label: "Kind", format: "badge", labels: DATASET_KINDS },
        { key: "query.limit", label: "Up to", format: "number" },
      ],
      sections: [
        {
          title: "Rows",
          kind: "table",
          key: "rows",
          columns: [
            { key: "name", label: "Row" },
            {
              key: "kind",
              label: "From",
              format: "badge",
              width: "6rem",
              labels: { trace: "A trace", values: "Values" },
            },
            { key: "input", label: "Input", content: true, hiddenBelow: "md" },
            { key: "version", label: "Version", format: "number", width: "5rem" },
          ],
        },
      ],
    },
  },
  {
    tool: "evals_get_case",
    config: {
      root: "",
      title: "name",
      fields: [
        { key: "version.number", label: "Version", format: "number" },
        { key: "version.input", label: "Input", content: true },
        { key: "version.expectedOutput", label: "Expected output", content: true },
        { key: "version.sourceOutput", label: "Output in the trace", content: true },
        { key: "version.earlierTurns", label: "Earlier turns", format: "number" },
        { key: "version.toolFixtures", label: "Tool fixtures", format: "number" },
        { key: "version.createdAt", label: "Saved", format: "date" },
        { key: "caseId", label: "Case ID", format: "id" },
      ],
      sections: [{ title: "Labels", kind: "list", key: "labels" }],
    },
  },
  {
    // components/console/evals/TrialView.tsx: result, output, scorers, then the tool calls.
    tool: "evals_get_trial",
    config: {
      root: "",
      title: "caseName",
      subtitle: "trialId",
      fields: [
        {
          key: "result",
          label: "Result",
          format: "badge",
          tones: TRIAL_RESULT_TONES,
          labels: TRIAL_RESULT_LABELS,
        },
        { key: "reason", label: "Why", content: true },
        { key: "output", label: "Output", content: true },
        { key: "durationMs", label: "Duration", format: "duration" },
        { key: "costUsd", label: "Cost", format: "currency" },
        { key: "traceId", label: "Trace", format: "id" },
        { key: "sandboxRunId", label: "Sandbox run", format: "id" },
      ],
      sections: [
        {
          title: "Scorers",
          kind: "table",
          key: "scorers",
          columns: [
            { key: "name", label: "Scorer" },
            {
              key: "status",
              label: "Result",
              format: "badge",
              width: "6rem",
              tones: TRIAL_RESULT_TONES,
              labels: TRIAL_RESULT_LABELS,
            },
            { key: "reason", label: "Reason", content: true },
            { key: "kind", label: "Kind", format: "badge", width: "6rem", labels: SCORER_KINDS },
          ],
        },
        {
          title: "Tool calls",
          kind: "table",
          key: "toolCalls",
          columns: [
            { key: "name", label: "Tool" },
            { key: "arguments", label: "Arguments", content: true },
          ],
        },
      ],
    },
  },
  // Sandboxes (components/console/sandboxes): a version's configuration and one run.
  {
    tool: "sandbox_get_version",
    config: {
      root: "",
      title: "name",
      subtitle: "versionId",
      consolePath: "/project/{projectId}/sandboxes/{name}",
      fields: [
        {
          key: "status",
          label: "Status",
          format: "badge",
          tones: VERSION_STATUS_TONES,
          labels: VERSION_STATUS_LABELS,
        },
        { key: "reason", label: "Why" },
        // The console's name of the version (`version-label.ts`): its pull request or branch.
        // Only with the `sandboxVersionSource` switch: left out when the version has no label.
        { key: "label", label: "Version", optional: true },
        { key: "git.commit", label: "Commit", format: "id" },
        { key: "createdAt", label: "Pushed", format: "date" },
        { key: "timeoutSeconds", label: "Timeout (s)", format: "number" },
        { key: "input.example", label: "Input example" },
        {
          key: "smoke.ok",
          label: "Smoke check",
          format: "badge",
          tones: { true: "success", false: "danger" },
          labels: { true: "Passed", false: "Failed" },
        },
        { key: "smoke.durationMs", label: "Smoke check took", format: "duration" },
      ],
      sections: [
        {
          title: "Params",
          kind: "table",
          key: "params",
          columns: [
            { key: "name", label: "Param" },
            { key: "type", label: "Type", width: "6rem" },
            { key: "default", label: "Default", width: "9rem" },
          ],
        },
        {
          title: "Tools",
          kind: "table",
          key: "tools",
          columns: [
            { key: "name", label: "Tool" },
            {
              key: "mode",
              label: "Mode",
              format: "badge",
              width: "7rem",
              tones: { live: "warning", simulated: "neutral" },
              labels: { live: "Live", simulated: "Simulated" },
            },
          ],
        },
        {
          title: "Secrets",
          kind: "table",
          key: "secrets",
          columns: [
            { key: "name", label: "Secret" },
            {
              key: "source",
              label: "Set for",
              format: "badge",
              width: "7rem",
              tones: { sandbox: "success", project: "success", missing: "danger" },
              labels: { sandbox: "Sandbox", project: "Project", missing: "Missing" },
            },
          ],
        },
      ],
    },
  },
  {
    tool: "sandbox_get_run",
    config: {
      root: "",
      title: "runId",
      fields: [
        {
          key: "status",
          label: "Status",
          format: "badge",
          tones: SANDBOX_RUN_TONES,
          labels: SANDBOX_RUN_LABELS,
        },
        { key: "error.message", label: "Error", content: true },
        { key: "input", label: "Input", content: true },
        { key: "output", label: "Output", content: true },
        { key: "params", label: "Params", content: true },
        { key: "durationMs", label: "Duration", format: "duration" },
        { key: "createdAt", label: "Started", format: "date" },
        { key: "traceId", label: "Trace", format: "id" },
        { key: "versionId", label: "Version", format: "id" },
        { key: "logs.text", label: "Logs", content: true },
      ],
      sections: [
        {
          title: "Tool calls",
          kind: "table",
          key: "toolCalls",
          columns: [
            { key: "name", label: "Tool" },
            { key: "source", label: "Mode", width: "7rem" },
            { key: "arguments", label: "Arguments", content: true, hiddenBelow: "sm" },
          ],
        },
      ],
    },
  },
  {
    // lib/console/onboarding/flow: the project's steps in their order, as onboarding_status returns them.
    tool: "onboarding_status",
    config: {
      root: "",
      title: "project.name",
      subtitle: "summary",
      fields: [
        { key: "next", label: "Next step" },
        {
          key: "complete",
          label: "Onboarding",
          format: "badge",
          tones: { true: "success", false: "neutral" },
          labels: { true: "Complete", false: "In progress" },
        },
      ],
      sections: [
        {
          title: "Steps",
          kind: "table",
          key: "steps",
          columns: [
            { key: "title", label: "Step" },
            {
              key: "state",
              label: "State",
              format: "status",
              width: "7rem",
              tones: ONBOARDING_STATE_TONES,
              labels: ONBOARDING_STATE_LABELS,
            },
            { key: "personStep", label: "A person's step", hiddenBelow: "md" },
            { key: "action", label: "What to do", hiddenBelow: "md" },
          ],
        },
      ],
    },
  },
];

const view: ViewBindings<DetailBinding> = {
  title: "Detail",
  description: "One Ratel item: its facts, then its lists, as the console's panel shows it.",
  bindings: detailBindings.filter((binding) => binding.tool !== "get_trace"),
};

export default view;
