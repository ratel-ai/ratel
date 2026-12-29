import { z } from "zod";
import type { Playbook } from "./types";

/** A playbook: lessons that go with the prompt. Pure. */

const MAX_ITEMS = 200;
const MAX_ITEM_CHARS = 2_000;

export const playbookSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        text: z.string().trim().min(1).max(MAX_ITEM_CHARS),
        helpful: z.number().int().min(0),
        harmful: z.number().int().min(0),
      }),
    )
    .max(MAX_ITEMS)
    .refine(
      (items) => new Set(items.map(({ id }) => id)).size === items.length,
      "two items have the same id",
    ),
}) satisfies z.ZodType<Playbook>;
