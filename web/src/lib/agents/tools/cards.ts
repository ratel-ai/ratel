import { type ToolSet, tool } from "ai";
import { z } from "zod";
import { type CardSeverity, cardTypeOf } from "@/lib/agents/cards/domain";
import type { CardStore, FindingInput, FindingResult } from "@/lib/agents/cards/store";
import {
  type CardAction,
  evidenceSchema,
  severitySchema,
  visualSchema,
} from "@/lib/agents/cards/types";
import { findingKeyOf } from "@/lib/agents/memory/domain";
import type { MemoryStore } from "@/lib/agents/memory/store";
import type { AgentThread } from "@/lib/agents/threads/types";
import type { McpOperation } from "@/lib/mcp/registry";
import type { AgentToolset } from "./toolset";

/**
 * The agent's two `propose`-class tools (ADR-0016, spec section 8): `propose_action` makes a
 * proposal card that holds one operation call, and `notify_team` makes a notification card. They
 * change nothing else: the operation runs only when a member accepts the card.
 *
 * A proposal names an operation of the run's own toolset, so an operation that the flags or the
 * identity leave out is unknown here too. Its params are checked against the operation's schema
 * now, so an accepted card does not fail on its params; secret params are never stored. A run
 * that requires it (the trace sweep) refuses a proposal without a visual. A finding that the team
 * rejected (a live project memory item with its key, spec 7) is refused with the item's id, so the
 * agent does not propose it again and cites the item. A rejected alert does not refuse a fix of the
 * same finding (`rejectStops`).
 */

export const PROPOSE_TOOL_ID = "propose_action";
export const NOTIFY_TOOL_ID = "notify_team";
export const CARD_TOOL_IDS: readonly string[] = [PROPOSE_TOOL_ID, NOTIFY_TOOL_ID];

/**
 * The limits a run's cards meet. The project's daily cap and minimum severity hold back what the
 * agent finds on its own (routines); a card a member asked for, their question's answer or a
 * change they asked to see, is never refused by them.
 */
export function cardLimits(
  settings: { cardDailyCap: number; cardMinSeverity: CardSeverity },
  run: { asked: boolean },
): CardToolsContext["limits"] {
  return run.asked
    ? { dailyCap: Number.MAX_SAFE_INTEGER, minSeverity: "info" }
    : { dailyCap: settings.cardDailyCap, minSeverity: settings.cardMinSeverity };
}

export type CardToolsContext = {
  thread: AgentThread;
  store: Pick<CardStore, "recordFinding">;
  limits: { dailyCap: number; minSeverity: CardSeverity };
  now?: () => Date;
  /**
   * A proposal must have a visual (the system trace sweep): one without is refused with a
   * message, so the model adds trace ids or a widget definition and tries again in the run.
   */
  requireVisual?: boolean;
  /** The memory of the team's rejects; absent, no finding is refused for its feedback. */
  memory?: Pick<MemoryStore, "rejectedFinding">;
  /**
   * A run on one code change (the code change watch): each card's title starts with the
   * change's headline, and its dedupe key is the change's, so the change has one card at most.
   */
  change?: { headline: string; dedupeKey: string };
  /**
   * An Overview run (`overview/`): the cards the member has in view, by id, and who sees each
   * (`null`: the whole project). A card may supersede only these, and the new card is seen by
   * whoever saw the card it replaces; a card that replaces none is the member's.
   */
  replaceable?: ReadonlyMap<string, string | null>;
  /** The most cards this run makes; past it a card is refused. No cap by default. */
  maxCards?: number;
  /**
   * A chat with a member: only `propose_action`, so a change they asked to see
   * is a card they accept; an answer stays in the chat.
   */
  proposeOnly?: boolean;
};

export type CardToolRefusal = {
  isError: true;
  error:
    | "unknown_operation"
    | "not_an_action"
    | "invalid_params"
    | "missing_visual"
    | "below_min_severity"
    | "daily_cap"
    | "rejected_before"
    | "not_in_view"
    | "run_cap";
  message: string;
  issues?: string[];
  /** The memory item that holds the team's reject, for `rejected_before`. */
  memoryId?: string;
};

export type CardToolResult =
  | {
      cardId: string;
      outcome: "created" | "updated" | "unchanged";
      status: string;
      summary: string;
      message?: string;
    }
  | CardToolRefusal;

const TITLE_MAX = 120;

const cardFields = {
  title: z.string().trim().min(1).max(TITLE_MAX).describe("What needs the team, in a few words."),
  summary: z.string().trim().min(1).max(600).describe("Two or three sentences: what you found."),
  why: z.string().trim().max(600).optional().describe("Why it matters to the team."),
  severity: severitySchema.describe("info, low, medium, high or critical."),
  evidence: evidenceSchema.default([]).describe("The facts the card stands on, from your tools."),
  visual: visualSchema
    .optional()
    .describe("What the console shows on the card: a widget definition, trace ids, an eval."),
  dedupeKey: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "A stable key for this finding. A card that is still open with the same key is updated, not repeated.",
    ),
  contextFor: z
    .array(z.string().uuid())
    .max(5)
    .optional()
    .describe("Ids of open cards that this card holds context for."),
  supersedes: z
    .array(z.string().uuid())
    .max(5)
    .optional()
    .describe("Ids of cards this card replaces."),
};

const proposeInput = z.object({
  operationId: z
    .string()
    .min(1)
    .describe("The id of the tool that makes the change, from search_capabilities."),
  params: z.record(z.string(), z.unknown()).describe("Its args, as invoke_tool would take them."),
  ...cardFields,
});

/** What a card says, as the agent writes it: the input of `notify_team`. */
export const cardFindingSchema = z.object(cardFields);

/** The toolset with the two card tools beside the capability tools. */
export function withCardTools(toolset: AgentToolset, context: CardToolsContext): AgentToolset {
  const cardTools = buildCardTools(toolset, context);
  return {
    ...toolset,
    tools: { ...toolset.tools, ...cardTools },
    riskOf: (id) => (CARD_TOOL_IDS.includes(id) ? "propose" : toolset.riskOf(id)),
  };
}

export function buildCardTools(
  toolset: Pick<AgentToolset, "registry">,
  context: CardToolsContext,
): ToolSet {
  // The cards this run made, for its cap.
  const made = { count: 0 };
  return {
    [PROPOSE_TOOL_ID]: tool({
      description:
        "Propose one change to the team as a card: one tool that changes state (an act tool) and its args. Nothing runs now; it runs when a member accepts the card. Use it for a change you recommend, or when a tool answered needs_proposal.",
      inputSchema: proposeInput,
      execute: async (input) => propose(toolset, context, made, input),
    }),
    ...(context.proposeOnly
      ? {}
      : {
          [NOTIFY_TOOL_ID]: tool({
            description:
              "Tell the team something as a card that members ack: a finding, a risk, a result, or a fix that no tool of yours can make (a change in the team's code). Use it only for what the team must see.",
            inputSchema: cardFindingSchema,
            execute: async (input) =>
              record(context, made, {
                ...findingFields(input, context.change),
                kind: "notification",
              }),
          }),
        }),
  };
}

async function propose(
  toolset: Pick<AgentToolset, "registry">,
  context: CardToolsContext,
  made: { count: number },
  input: z.infer<typeof proposeInput>,
): Promise<CardToolResult> {
  if (context.requireVisual && !input.visual) {
    return refusal(
      "missing_visual",
      'This run\'s proposals need a visual: add trace ids or a widget definition. Set `visual` to the failing traces ({ type: "traces", traceIds }) or to a widget definition that shows the pattern, then call propose_action again. No card was made.',
    );
  }
  const action = proposalAction(toolset.registry, input.operationId, input.params);
  if ("isError" in action) return action;
  return record(context, made, {
    ...findingFields(input, context.change),
    kind: "proposal",
    action,
  });
}

/**
 * A proposal's call, checked against the toolset's registry: an operation of the toolset that
 * changes state, with params that fit its schema. Secret params are left out, so a card never
 * stores them.
 */
export function proposalAction(
  registry: AgentToolset["registry"],
  operationId: string,
  params: Record<string, unknown>,
): CardAction | CardToolRefusal {
  const operation = registry.get(operationId);
  if (!operation) {
    return refusal(
      "unknown_operation",
      `No tool ${operationId} is available in this project. Find one with search_capabilities.`,
    );
  }
  if (!operation.mutates) {
    return refusal(
      "not_an_action",
      `${operation.id} changes nothing, so it needs no proposal. Call it with invoke_tool.`,
    );
  }
  const kept = withoutSecrets(operation, params);
  const parsed = operation.params.safeParse(kept);
  if (!parsed.success) {
    return {
      ...refusal("invalid_params", `The args do not fit ${operation.id}. No card was made.`),
      issues: parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "(args)"}: ${issue.message}`,
      ),
    };
  }
  return { operationId: operation.id, params: kept };
}

async function record(
  context: CardToolsContext,
  made: { count: number },
  finding: Omit<
    FindingInput,
    "projectId" | "organizationId" | "threadId" | "runJobId" | "privateTo"
  >,
): Promise<CardToolResult> {
  const now = context.now?.() ?? new Date();
  const { thread } = context;
  const reader = readerOf(context, finding.supersedes ?? []);
  if (!reader.ok) return refusal("not_in_view", reader.message);
  if (context.maxCards !== undefined && made.count >= context.maxCards) {
    return refusal("run_cap", `This run makes ${context.maxCards} cards at most. Stop here.`);
  }
  const rejected = await context.memory?.rejectedFinding(
    thread.projectId,
    findingKeyOf({ dedupeKey: finding.dedupeKey ?? null, title: finding.title }),
    cardTypeOf(finding.action),
    now,
  );
  if (rejected) {
    return {
      ...refusal(
        "rejected_before",
        `The team rejected this finding before [memory:${rejected.id}]: ${rejected.content} No card was made. Do not propose it again; tell the member and cite [memory:${rejected.id}].`,
      ),
      memoryId: rejected.id,
    };
  }
  const result = await context.store.recordFinding(
    {
      ...finding,
      projectId: thread.projectId,
      organizationId: thread.organizationId,
      threadId: thread.id,
      runJobId: thread.runJobId,
      // A card of a member's private thread is theirs alone (plan decision private-cards); a
      // replacement on the Overview is seen by whoever saw the card it replaces.
      privateTo: reader.privateTo,
    },
    { ...context.limits, dayStart: utcDayStart(now) },
  );
  if (result.outcome !== "refused") made.count += 1;
  return toolResult(result);
}

/** Who sees the new card: the thread's readers, or on the Overview those of the card it replaces. */
function readerOf(
  context: CardToolsContext,
  supersedes: readonly string[],
): { ok: true; privateTo: string | null } | { ok: false; message: string } {
  const { replaceable, thread } = context;
  if (!replaceable || supersedes.length === 0) return { ok: true, privateTo: thread.privateTo };
  const readers = new Set<string | null>();
  for (const id of supersedes) {
    if (!replaceable.has(id)) {
      return {
        ok: false,
        message: `Card ${id} is not one the member has in view. Replace only the cards listed in your instructions, or make a new card. No card was made.`,
      };
    }
    readers.add(replaceable.get(id) ?? null);
  }
  if (readers.size > 1) {
    return {
      ok: false,
      message:
        "These cards are seen by different people: replace a shared card and a private one with separate cards. No card was made.",
    };
  }
  return { ok: true, privateTo: [...readers][0] ?? null };
}

function toolResult(result: FindingResult): CardToolResult {
  if (result.outcome === "refused") return refusal(result.reason, result.message);
  const verb = { created: "Made", updated: "Updated", unchanged: "Kept" }[result.outcome];
  return {
    cardId: result.card.id,
    outcome: result.outcome,
    status: result.card.status,
    summary: `${verb} card: ${result.card.title}`,
    ...(result.outcome === "unchanged" ? { message: result.message } : {}),
  };
}

function findingFields(
  input: z.infer<typeof cardFindingSchema>,
  change?: CardToolsContext["change"],
) {
  return {
    severity: input.severity,
    title: change ? headlined(change.headline, input.title) : input.title,
    summary: input.summary,
    why: input.why,
    evidence: input.evidence,
    visual: input.visual,
    dedupeKey: change?.dedupeKey ?? input.dedupeKey,
    contextFor: input.contextFor,
    supersedes: input.supersedes,
  };
}

/** The title with the headline first, cut to the title's longest length. */
function headlined(headline: string, title: string): string {
  if (title.startsWith(headline)) return title;
  const full = `${headline}: ${title}`;
  return full.length > TITLE_MAX ? `${full.slice(0, TITLE_MAX - 1).trimEnd()}…` : full;
}

function refusal(error: CardToolRefusal["error"], message: string): CardToolRefusal {
  return { isError: true, error, message };
}

function withoutSecrets(
  operation: McpOperation,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const secrets = operation.secretParams ?? [];
  return Object.fromEntries(Object.entries(params).filter(([key]) => !secrets.includes(key)));
}

function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}
