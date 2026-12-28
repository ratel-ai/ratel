import { z } from "zod";
import type {
  CardKind,
  CardLinkKind,
  CardOutcome,
  CardSeverity,
  CardStatus,
  CardSurface,
} from "./domain";
import { SEVERITIES } from "./domain";

/**
 * Cards as the agents' code sees them, independent of the tables, and the schemas of what the
 * agent writes on a card: its evidence and its visual. The visual is a reference to something the
 * console renders already, never an image.
 */

const MAX_EVIDENCE = 8;
const MAX_VISUALS = 4;
const MAX_TRACE_IDS = 10;

export const severitySchema = z.enum(SEVERITIES as [CardSeverity, ...CardSeverity[]]);

export const evidenceSchema = z
  .array(
    z.object({
      label: z.string().trim().min(1).max(200).describe("One fact the card stands on."),
      value: z.string().trim().max(200).optional().describe("Its number or name, when it has one."),
      traceIds: z.array(z.string().min(1)).max(MAX_TRACE_IDS).optional(),
    }),
  )
  .max(MAX_EVIDENCE);

/** One thing the console can render on a card. */
export const visualRefSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("widget"),
    /** A dashboard widget definition, as `draft_widgets` returns it. */
    definition: z.record(z.string(), z.unknown()),
  }),
  z.object({
    type: z.literal("traces"),
    traceIds: z.array(z.string().min(1)).min(1).max(MAX_TRACE_IDS),
  }),
  z.object({
    type: z.literal("eval"),
    evalId: z.string().min(1),
    runId: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("fix"),
    /** A fix of Improvements (`craft:<id>`, `issue:<id>`, …): "Review fix" opens its panel. */
    fixId: z.string().min(1).max(300),
  }),
]);

export const visualSchema = z.array(visualRefSchema).min(1).max(MAX_VISUALS);

export type CardEvidence = z.infer<typeof evidenceSchema>;
export type CardVisual = z.infer<typeof visualSchema>;

/** A proposal's one executable action: an MCP operation and its params (secrets never stored). */
export type CardAction = { operationId: string; params: Record<string, unknown> };

export type Card = {
  id: string;
  projectId: string;
  organizationId: string;
  agent: string;
  kind: CardKind;
  status: CardStatus;
  outcome: CardOutcome | null;
  severity: CardSeverity;
  title: string;
  summary: string;
  why: string | null;
  evidence: CardEvidence;
  visual: CardVisual | null;
  action: CardAction | null;
  dedupeKey: string | null;
  threadId: string;
  runJobId: string | null;
  findings: number;
  resolvedBy: string | null;
  resolvedByName: string | null;
  resolvedVia: CardSurface | null;
  resolvedAt: Date | null;
  feedback: string | null;
  failure: string | null;
  result: unknown;
  /** The one member who sees it; null: the whole project. */
  privateTo: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type CardLinkRow = { fromCardId: string; toCardId: string; kind: CardLinkKind };
