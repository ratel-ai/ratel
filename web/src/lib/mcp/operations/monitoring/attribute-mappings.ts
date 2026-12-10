import { z } from "zod";
import { ADMINS_ONLY, changeAttributeMapping } from "@/lib/ingest/attribute-mappings/actions";
import {
  ATTRIBUTE_CONCEPTS,
  type AttributeConcept,
  MAX_MAPPED_KEYS,
  parseMappedKeys,
} from "@/lib/ingest/attribute-mappings/concepts";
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
  saveAttributeMapping,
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
  .describe("What the keys hold. session: the session id of a trace.");
const keyList = z.array(z.string().max(200)).max(20);

/** When a change applies, as each answer says it. */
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
        "The attribute keys that this project uses as the session id. Ratel reads them before gen_ai.conversation.id. With keys, the tool also previews them on stored traces of the last 7 days: the share of traces that have them, the number of sessions, the traces per session, the current sessions and warnings. It changes nothing. change_attribute_mapping sets the keys.",
      keywords: ["session id attribute", "session key", "preview session key", "attribute mapping"],
      scope: "project",
      mutates: false,
      params: z.object({
        ...projectScoped,
        concept,
        keys: keyList
          .optional()
          .describe(
            `The attribute keys to preview, the first key first. At most ${MAX_MAPPED_KEYS}. Omit them to read the active mapping only.`,
          ),
      }),
      async execute(ctx, params) {
        const { projectId } = ctx;
        const active = (await loadAttributeMappings(projectId, deps.db()))[params.concept] ?? [];
        if (!params.keys)
          return {
            data: {
              summary: activeText(params.concept, active),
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
            summary: `${previewText(parsed.keys, preview)} ${activeText(params.concept, active)}`,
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
        "Set or remove the attribute keys that this project uses as the session id (organization admins only). Ratel reads them before gen_ai.conversation.id and the other known keys. A set replaces all the keys. The change applies to the traces that arrive after it, and can take 1 minute. Stored traces do not change. First preview the keys with get_attribute_mapping.",
      keywords: ["set session id", "use attribute as session id", "remove attribute mapping"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        concept,
        action: z.enum(["set", "remove"]),
        keys: keyList
          .optional()
          .describe(
            `With set: the span or resource attribute keys, the first key first. At most ${MAX_MAPPED_KEYS}. Example: ["order_ref"].`,
          ),
      }),
      // Dispatch asks it for a caller, and the Ratel agent for the person who approves its call.
      async authorize(ctx) {
        if ((await roleOf(ctx)) !== "admin") throw forbidden(ADMINS_ONLY);
      },
      async execute(ctx, params) {
        const { projectId } = ctx;
        if (params.action === "remove" && params.keys)
          throw invalidParams("keys goes with action set only.");
        const db = deps.db();
        const result = await changeAttributeMapping(
          projectId,
          params.action === "set"
            ? { action: "set", concept: params.concept, keys: params.keys ?? [] }
            : { action: "remove", concept: params.concept },
          {
            findProjectScope: async () => ({
              project: { id: projectId },
              organization: { id: ctx.organizationId ?? "" },
              role: await roleOf(ctx),
            }),
            // A support session is a browser's.
            isRestricted: async () => false,
            load: (id) => loadAttributeMappings(id, db),
            save: (id, of, keys) => saveAttributeMapping(id, of, keys, db),
            remove: (id, of) => deleteAttributeMapping(id, of, db),
            observe: observeChange(deps, ctx, "project_settings_updated"),
          },
        );
        if (!result.ok)
          throw result.reason === "forbidden"
            ? forbidden(result.error)
            : invalidParams(result.error);
        const { keys, previousKeys } = result;
        const warnings = keys.length > 0 ? await warningsOf(ctx, keys, deps) : [];
        return {
          data: {
            summary: [
              activeText(params.concept, keys),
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
function activeText(of: AttributeConcept, keys: readonly string[]): string {
  return keys.length > 0
    ? `Active ${of} mapping: ${keys.join(", then ")}, then the standard keys.`
    : `No ${of} mapping is active. Ratel reads the standard keys.`;
}

/** The warnings of the preview. The mapping is stored already, so a failed read is one more warning. */
async function warningsOf(
  ctx: OperationContext,
  keys: readonly string[],
  deps: MonitoringDeps,
): Promise<PreviewWarning[]> {
  try {
    const options = { db: deps.db(), now: deps.now() };
    return (await previewSessionKeys(ctx.projectId, keys, options)).warnings;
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
      key,
      order: index + 1,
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
