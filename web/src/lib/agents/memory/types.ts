import { z } from "zod";
import type { CardType } from "@/lib/agents/cards/domain";

/**
 * What the agents remember (spec section 7, D23), as the code sees it. A `project` item belongs
 * to the project: every member sees it, and each change of it is audited. A `user` item belongs to
 * one member: only that member sees it and changes it.
 */

export type MemoryScope = "project" | "user";
export type MemoryKind = "fact" | "feedback";
export type MemorySource = "thread" | "card" | "user";
export type MemorySignal = "reject" | "skip" | "accept";

export type MemoryItem = {
  id: string;
  projectId: string;
  organizationId: string;
  scope: MemoryScope;
  userId: string | null;
  kind: MemoryKind;
  content: string;
  source: MemorySource;
  sourceId: string | null;
  /** The thread the source opens in: the thread itself, or the card's thread. */
  sourceThreadId: string | null;
  findingKey: string | null;
  signal: MemorySignal | null;
  /** The type of the card that the feedback is about; null without a card, or when it is gone. */
  cardType: CardType | null;
  confidence: number;
  authorId: string;
  authorName: string | null;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type NewMemoryItem = Omit<
  MemoryItem,
  "id" | "sourceThreadId" | "cardType" | "createdAt" | "updatedAt"
>;

export const MAX_MEMORY_LENGTH = 1_000;

/** The author of the Project Agent's own items. */
export const PROJECT_AGENT_AUTHOR = { id: "project-agent", name: "Project Agent" } as const;

/** The name of the admins' items in a run: `FIX_RULE` refers to the list by it. */
export const ADMIN_LIST = "Instructions of the admins";

export const memoryScopeSchema = z.enum(["project", "user"]);

export const memoryContentSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_MEMORY_LENGTH)
  .describe("The fact or the preference, in one or two plain sentences.");

/** The fields a member writes for a new item. */
export const memoryFieldsSchema = z.object({
  scope: memoryScopeSchema
    .default("project")
    .describe("project: the whole team's. user: only yours, and only you see it."),
  content: memoryContentSchema,
});

/** A change of an item: its content, and how long it counts. */
export const memoryPatchSchema = z.object({
  content: memoryContentSchema.optional(),
  expiresAt: z
    .string()
    .datetime({ offset: true })
    .nullable()
    .optional()
    .describe("When it stops counting (ISO 8601), or null to keep it."),
});
