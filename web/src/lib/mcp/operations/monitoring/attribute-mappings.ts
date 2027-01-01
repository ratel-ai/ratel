import { z } from "zod";
import { ADMINS_ONLY, changeAttributeMapping } from "@/lib/ingest/attribute-mappings/actions";
import {
  ATTRIBUTE_CONCEPTS,
  MAX_MAPPED_KEYS,
  parseMappedKeys,
} from "@/lib/ingest/attribute-mappings/concepts";
import {
  DECISION_FIELDS,
  type DecisionMapping,
  decisionKeys,
  parseDecisionMapping,
} from "@/lib/ingest/attribute-mappings/decision";
import {
  type DecisionPreview,
  previewDecisionMapping,
} from "@/lib/ingest/attribute-mappings/decision-preview";
import { MAPPINGS_MS } from "@/lib/ingest/attribute-mappings/ingest";
import {
  type PreviewKey,
  type PreviewSessions,
  type PreviewWarning,
  previewSessionKeys,
  type SessionPreview,
} from "@/lib/ingest/attribute-mappings/preview";
import {
  deleteAttributeMapping,
  loadAttributeMappings,
  saveDecisionMappings,
  saveSessionKeys,
} from "@/lib/ingest/attribute-mappings/store";
import { forbidden, invalidParams } from "@/lib/mcp/errors";
import { projectScoped } from "@/lib/mcp/operations/params";
import {
  callerRole,
  editionKeysActAsAdmin,
  type KeysActAsAdmin,
} from "@/lib/mcp/operations/repositories";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { defaultMonitoringDeps, type MonitoringDeps, observeChange } from "./deps";

/**
 * The attribute keys a project sends a concept under (ADR-0026), for an agent only: the console has
 * no page for them. `get_attribute_mapping` reads the mapping and previews other keys. It changes
 * nothing, so the Ratel agent runs it without an approval. `change_attribute_mapping` sets and
 * removes it, so the Ratel agent asks for one.
 */

const concept = z
  .enum(ATTRIBUTE_CONCEPTS)
  .describe(
    "What the keys hold. session: the session id of a trace. decision: what a filter, a rerank or a guardrail of the agent removed and kept, which the session replay shows as a step.",
  );
const keyList = z.array(z.string().max(200)).max(20);
const key = (holds: string) => z.string().max(200).optional().describe(`The key of ${holds}.`);
const decision = z.object({
  name: z
    .string()
    .max(200)
    .describe(
      "What the surfaces call the decision, for example Book relevance. A set with the name of an existing mapping replaces it.",
    ),
  input: key("how many items came in"),
  kept: key("how many items stayed"),
  removed: key("how many items were taken out"),
  unsure: key("how many kept items the check was not sure about"),
  threshold: key("the cut-off"),
  duration_ms: key("how long it took, in milliseconds"),
  skipped: key("a count or a boolean: the decision did not run"),
  timeout: key("a count or a boolean: the decision ran out of time"),
  error: key("a count or a boolean: the decision failed"),
  after_tool: z
    .string()
    .max(200)
    .optional()
    .describe(
      "The tool whose results it filters. Keys on the root span have no start, so the step goes after the call of this tool.",
    ),
});

/** When a change of a decision applies: the replay reads the stored spans at each view. */
const DECISION_APPLIES = {
  withinSeconds: 0,
  storedTraces: "included",
  message:
    "The change applies at once, to the stored traces too. Ratel reads the keys each time it shows a session.",
} as const;

/** When a change of the session id applies, as each answer says it. */
const APPLIES = {
  withinSeconds: MAPPINGS_MS / 1_000,
  storedTraces: "unchanged",
  message:
    "The change applies to the traces that arrive after it. It can take 1 minute to apply. Ratel does not change the stored traces.",
} as const;

const HINT =
  "Tell the user the effect in plain words. An organization admin sets the keys with change_attribute_mapping.";
/** A text that the Ratel agent writes in one step with a change shows only after the decision. */
const HINT_WITH_WARNINGS =
  "Tell the user the effect and each warning in plain words, and ask if they want the change. Wait for the answer. Do not call change_attribute_mapping in the same step. An organization admin sets the keys.";

export function attributeMappingReadOperations(
  deps: MonitoringDeps = defaultMonitoringDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "get_attribute_mapping",
      domain: "observability",
      title: "Get or preview an attribute mapping",
      description:
        "The project's own attribute keys of a concept. session: the session id, read before gen_ai.conversation.id. decision: what a filter of the agent removed and kept, when the spans have no ratel.decision.*. With keys (session) or decision, it previews them on the stored traces of the last 7 days, with warnings. It changes nothing. change_attribute_mapping sets them.",
      keywords: [
        "session id attribute",
        "session key",
        "preview session key",
        "attribute mapping",
        "decision attributes",
        "filter or rerank in the replay",
      ],
      scope: "project",
      mutates: false,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        concept,
        keys: keyList
          .optional()
          .describe(
            `With session: the attribute keys to preview, the first key first. At most ${MAX_MAPPED_KEYS}. Omit them to read the active mapping only.`,
          ),
        decision: decision
          .optional()
          .describe(
            "With decision: the mapping to preview, with the attribute key of each field that the spans have. Omit it to read the active mappings only.",
          ),
      }),
      async execute(ctx, params) {
        const { projectId } = ctx;
        onlyOf(params);
        const mappings = await loadAttributeMappings(projectId, deps.db());
        if (params.concept === "decision")
          return readDecisions(projectId, mappings.decision ?? [], params.decision, deps);
        const active = mappings.session ?? [];
        if (!params.keys)
          return {
            data: {
              summary: activeText(active),
              concept: params.concept,
              keys: active,
              rows: rowsOf(active, active),
              applies: APPLIES,
            },
            hint: "Pass keys to preview other keys. An organization admin sets or removes the mapping with change_attribute_mapping.",
          };
        const parsed = parseMappedKeys(params.keys);
        if (!parsed.ok) throw invalidParams(parsed.error);
        const preview = await previewSessionKeys(projectId, parsed.keys, {
          db: deps.db(),
          now: deps.now(),
        });
        return {
          data: {
            summary: `${previewText(parsed.keys, preview)} ${activeText(active)}`,
            concept: params.concept,
            keys: active,
            rows: rowsOf(parsed.keys, active, preview.keys),
            preview: { keys: parsed.keys, ...shown(preview) },
            applies: APPLIES,
          },
          hint: preview.warnings.length > 0 ? HINT_WITH_WARNINGS : HINT,
        };
      },
    }),
  ];
}

export function attributeMappingWriteOperations(
  deps: MonitoringDeps = defaultMonitoringDeps,
  keysActAsAdmin: KeysActAsAdmin = editionKeysActAsAdmin,
): McpOperation[] {
  const roleOf = (ctx: OperationContext) => changerRole(ctx, keysActAsAdmin);
  return [
    defineOperation({
      id: "change_attribute_mapping",
      domain: "writes",
      title: "Change an attribute mapping",
      description:
        "Set or remove the project's own attribute keys of a concept (organization admins only). session: the session id. A set replaces all the keys, for the traces that arrive after it (up to 1 minute). decision: what a filter of the agent removed and kept. A set adds it or replaces the one of the same name, at once and for stored traces too. First preview with get_attribute_mapping.",
      keywords: [
        "set session id",
        "use attribute as session id",
        "remove attribute mapping",
        "show filter decisions in the replay",
      ],
      scope: "project",
      mutates: true,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        concept,
        action: z.enum(["set", "remove"]),
        keys: keyList
          .optional()
          .describe(
            `With session and set: the span or resource attribute keys, the first key first. At most ${MAX_MAPPED_KEYS}. Example: ["order_ref"].`,
          ),
        decision: decision
          .optional()
          .describe(
            "With decision and set: the attribute key of each field that the spans have. Map only the fields that they have.",
          ),
        name: z
          .string()
          .max(200)
          .optional()
          .describe("With decision and remove: the name of the mapping to remove."),
      }),
      // Dispatch asks it for a caller, and the Ratel agent for the person who approves its call.
      async authorize(ctx) {
        if ((await roleOf(ctx)) !== "admin") throw forbidden(ADMINS_ONLY);
      },
      async execute(ctx, params) {
        const { projectId } = ctx;
        const change = changeOf(params);
        const db = deps.db();
        const result = await changeAttributeMapping(projectId, change, {
          findProjectScope: async () => ({
            project: { id: projectId },
            organization: { id: ctx.organizationId ?? "" },
            role: await roleOf(ctx),
          }),
          // A support session is a browser's.
          isRestricted: async () => false,
          load: (id) => loadAttributeMappings(id, db),
          saveSession: (id, keys) => saveSessionKeys(id, keys, db),
          saveDecisions: (id, decisions) => saveDecisionMappings(id, decisions, db),
          remove: (id, of) => deleteAttributeMapping(id, of, db),
          observe: observeChange(deps, ctx, "project_settings_updated"),
        });
        if (!result.ok)
          throw result.reason === "forbidden"
            ? forbidden(result.error)
            : invalidParams(result.error);
        if (change.concept === "decision")
          return changedDecisions(ctx, result.mappings.decision ?? [], change, deps);
        const keys = result.mappings.session ?? [];
        const previousKeys = result.previous.session ?? [];
        const warnings = keys.length > 0 ? await warningsOf(ctx, keys, deps) : [];
        return {
          data: {
            summary: [
              activeText(keys),
              APPLIES.message,
              ...warnings.map(({ message }) => `Warning: ${message}`),
            ].join(" "),
            concept: params.concept,
            keys,
            previousKeys,
            applies: APPLIES,
            warnings,
          },
          hint: "get_attribute_mapping shows the active keys. list_traces and get_session show the sessions of the traces that arrive from now on.",
        };
      },
    }),
  ];
}

/** The mapping as a sentence. */
function activeText(keys: readonly string[]): string {
  return keys.length > 0
    ? `Active session mapping: ${keys.join(", then ")}, then the standard keys.`
    : "No session mapping is active. Ratel reads the standard keys.";
}

/* ------------------------------- decisions -------------------------------- */

type DecisionParam = z.infer<typeof decision>;
interface MappingParams {
  concept: (typeof ATTRIBUTE_CONCEPTS)[number];
  keys?: readonly string[];
  decision?: DecisionParam;
  name?: string;
}

/** Refuses a param of the other concept: it would be ignored without a word. */
function onlyOf({ concept: of, keys, decision: mapping, name }: MappingParams): void {
  if (of === "session" && (mapping || name !== undefined))
    throw invalidParams("decision and name go with the concept decision only.");
  if (of === "decision" && keys) throw invalidParams("keys goes with the concept session only.");
}

function changeOf(
  params: MappingParams & { action: "set" | "remove" },
): Parameters<typeof changeAttributeMapping>[1] {
  onlyOf(params);
  const { action, concept: of } = params;
  if (action === "set" && params.name !== undefined)
    throw invalidParams("name goes with action remove only. A set takes the name in decision.");
  if (action === "remove" && (params.keys || params.decision))
    throw invalidParams("keys and decision go with action set only.");
  if (of === "session")
    return action === "set"
      ? { action, concept: of, keys: params.keys ?? [] }
      : { action, concept: of };
  if (action === "remove") {
    if (!params.name) throw invalidParams("Pass the name of the decision mapping to remove.");
    return { action, concept: of, name: params.name };
  }
  if (!params.decision) throw invalidParams("Pass decision with the keys of its fields.");
  return { action, concept: of, decision: rawMapping(params.decision) };
}

function rawMapping({ name, after_tool, ...fields }: DecisionParam) {
  return { name, fields, afterTool: after_tool ?? null };
}

async function readDecisions(
  projectId: string,
  active: readonly DecisionMapping[],
  param: DecisionParam | undefined,
  deps: MonitoringDeps,
) {
  const read = {
    concept: "decision",
    decisions: active.map(shownMapping),
    applies: DECISION_APPLIES,
  };
  if (!param)
    return {
      data: {
        ...read,
        summary: activeDecisions(active),
        rows: active.flatMap((mapping) => decisionRows(mapping, "active")),
      },
      hint: "Pass decision to preview a mapping. list_attribute_keys shows the keys of the spans. An organization admin sets or removes a mapping with change_attribute_mapping.",
    };
  const parsed = parseDecisionMapping(rawMapping(param));
  if (!parsed.ok) throw invalidParams(parsed.error);
  const preview = await previewDecisionMapping(projectId, parsed.mapping, {
    db: deps.db(),
    now: deps.now(),
  });
  return {
    data: {
      ...read,
      summary: `${decisionPreviewText(parsed.mapping, preview)} ${activeDecisions(active)}`,
      rows: decisionRows(parsed.mapping, "preview", preview),
      preview: { decision: shownMapping(parsed.mapping), ...preview },
    },
    hint: preview.warnings.length > 0 ? HINT_WITH_WARNINGS : HINT,
  };
}

async function changedDecisions(
  ctx: OperationContext,
  active: readonly DecisionMapping[],
  change: Extract<Parameters<typeof changeAttributeMapping>[1], { concept: "decision" }>,
  deps: MonitoringDeps,
) {
  const name = (change.action === "set" ? change.decision.name : change.name).trim();
  const set = change.action === "set" ? active.find((item) => item.name === name) : undefined;
  const warnings = set
    ? await checked(ctx, async () => {
        const options = { db: deps.db(), now: deps.now() };
        return (await previewDecisionMapping(ctx.projectId, set, options)).warnings;
      })
    : [];
  return {
    data: {
      summary: [
        activeDecisions(active),
        DECISION_APPLIES.message,
        ...warnings.map(({ message }) => `Warning: ${message}`),
      ].join(" "),
      concept: "decision",
      decisions: active.map(shownMapping),
      applies: DECISION_APPLIES,
      warnings,
    },
    hint: "get_session shows the decision as a step of its turn. get_attribute_mapping shows the active mappings.",
  };
}

function shownMapping({ name, fields, afterTool }: DecisionMapping) {
  return { name, ...fields, after_tool: afterTool };
}

function activeDecisions(active: readonly DecisionMapping[]): string {
  if (active.length === 0)
    return "No decision mapping is active. Ratel reads the ratel.decision.* keys.";
  const each = active.map((mapping) => {
    const keys = decisionKeys(mapping).map(({ field, key: from }) => `${field} from ${from}`);
    const place = mapping.afterTool ? `, after ${mapping.afterTool}` : "";
    return `${mapping.name} (${keys.join(", ")}${place})`;
  });
  return `Active decision mappings: ${each.join("; ")}. Ratel reads the ratel.decision.* keys too.`;
}

function decisionPreviewText(
  mapping: DecisionMapping,
  { decisions, tracesRead, sampled, warnings }: DecisionPreview,
): string {
  const read = sampled ? `a sample of ${tracesRead} recent traces` : `${tracesRead} recent traces`;
  const ended = (["applied", "skipped", "timeout", "error", "unknown"] as const)
    .filter((outcome) => decisions[outcome] > 0)
    .map((outcome) => `${decisions[outcome]} ${outcome}`);
  return [
    `Preview of ${mapping.name} on ${read}: ${decisions.traces} ${decisions.traces === 1 ? "trace" : "traces"} would show the step (${Math.round(decisions.share * 100)}%)${ended.length > 0 ? `: ${ended.join(", ")}` : ""}.`,
    ...warnings.map(({ message }) => `Warning: ${message}`),
  ].join(" ");
}

function decisionRows(
  mapping: DecisionMapping,
  state: "active" | "preview",
  preview?: DecisionPreview,
) {
  return decisionKeys(mapping).map(({ field, key: name }) => {
    const found = preview?.keys.find((item) => item.field === field);
    return {
      id: `${mapping.name}:${field}`,
      key: name,
      order: DECISION_FIELDS.indexOf(field) + 1,
      holds: `${mapping.name}: ${field}`,
      state,
      ...(found ? { traces: found.traces, share: found.share } : {}),
    };
  });
}

/** The warnings of the preview. The mapping is stored already, so a failed read is one more warning. */
async function warningsOf(
  ctx: OperationContext,
  keys: readonly string[],
  deps: MonitoringDeps,
): Promise<PreviewWarning[]> {
  return checked(ctx, async () => {
    const options = { db: deps.db(), now: deps.now() };
    return (await previewSessionKeys(ctx.projectId, keys, options)).warnings;
  });
}

async function checked<W extends { code: string; message: string }>(
  ctx: OperationContext,
  check: () => Promise<W[]>,
): Promise<(W | { code: "not_checked"; message: string })[]> {
  try {
    return await check();
  } catch (err) {
    ctx.logger.error({ err, project_id: ctx.projectId }, "attribute mapping check failed");
    return [
      {
        code: "not_checked",
        message:
          "The mapping is active, but Ratel could not check the keys on stored traces. Preview the keys with get_attribute_mapping.",
      },
    ];
  }
}

function previewText(keys: readonly string[], preview: SessionPreview): string {
  const { mapped, current, tracesRead, sampled } = preview;
  const read = sampled ? `a sample of ${tracesRead} recent traces` : `${tracesRead} recent traces`;
  return [
    `Preview of ${keys.join(", ")} on ${read}: ${sessionsText(mapped)}.`,
    `Now: ${sessionsText(current)}.`,
    ...preview.warnings.map(({ message }) => `Warning: ${message}`),
  ].join(" ");
}

function sessionsText({ traces, share, sessions, tracesPerSession }: PreviewSessions): string {
  const { average, largest } = tracesPerSession;
  return `${traces} traces with a session id (${Math.round(share * 100)}%), ${sessions} sessions, ${average} traces per session on average and ${largest} at most`;
}

function shown({ keys: _, ...preview }: SessionPreview) {
  return preview;
}

function rowsOf(
  keys: readonly string[],
  active: readonly string[],
  seen: readonly PreviewKey[] = [],
) {
  return keys.map((key, index) => {
    const found = seen.find((item) => item.key === key);
    return {
      id: key,
      key,
      order: index + 1,
      holds: "Session id",
      state: active.includes(key) ? "active" : "preview",
      ...(found ? { traces: found.traces, share: found.share } : {}),
    };
  });
}

/**
 * The role a change runs with. The Ratel agent runs one only after a person approved it, and the
 * approval asks `authorize` for that person (`agents/cards/rights.ts`), so its call is an admin's.
 * A project key is an admin only with full access, and only where no member can make such a key: the
 * open-source edition, which has no sign-in over MCP.
 */
async function changerRole(
  ctx: OperationContext,
  keysActAsAdmin: KeysActAsAdmin,
): Promise<string | null> {
  return ctx.auth.kind === "project-agent" ? "admin" : callerRole(ctx, keysActAsAdmin);
}
