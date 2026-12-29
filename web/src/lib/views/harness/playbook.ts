import { z } from "zod";
import type { HarnessVariant, Playbook } from "./types";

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

const HEADING = `## Playbook

Lessons from earlier runs. Follow each lesson that applies to the task.`;

/**
 * The system prompt of a variant: its prompt, or the baseline's, and then its playbook as one fixed
 * section. The counters are for the method, so they are not in the text.
 */
export function variantText(baseText: string, { prompt, playbook }: HarnessVariant): string {
  const text = prompt?.text ?? baseText;
  const section = playbookSection(playbook);
  return section ? `${text.trimEnd()}\n\n${section}` : text;
}

/** The section of the playbook in a system prompt. Null: there is no lesson. */
export function playbookSection(playbook: Playbook | null): string | null {
  if (!playbook || playbook.items.length === 0) return null;
  const lessons = playbook.items.map((item) => `- ${item.text.trim().replace(/\s*\n\s*/g, " ")}`);
  return `${HEADING}\n\n${lessons.join("\n")}\n`;
}
