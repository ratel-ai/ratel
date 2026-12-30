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

/** What is live when a run starts: both of its arms have it. */
export type LiveBase = { baseText: string; basePlaybook: Playbook | null };

/**
 * The system prompt of a variant, with one playbook section at most. A part that the variant does not
 * change is the live one, so a run of one part tests it on top of the other. The counters are for
 * the method, so they are not in the text.
 */
export function variantText(base: LiveBase, variant: HarnessVariant): string {
  const text = variant.prompt?.text ?? base.baseText;
  const section = playbookSection(playbookOf(base, variant));
  return section ? `${text.trimEnd()}\n\n${section}` : text;
}

/** The playbook that a variant runs with. One with no lessons takes the live one away. */
export function playbookOf(
  { basePlaybook }: Pick<LiveBase, "basePlaybook">,
  { playbook }: HarnessVariant,
): Playbook | null {
  return playbook ?? basePlaybook;
}

/** The section of the playbook in a system prompt. Null: there is no lesson. */
export function playbookSection(playbook: Playbook | null): string | null {
  if (!playbook || playbook.items.length === 0) return null;
  const lessons = playbook.items.map((item) => `- ${item.text.trim().replace(/\s*\n\s*/g, " ")}`);
  return `${HEADING}\n\n${lessons.join("\n")}\n`;
}

const SECTION = new RegExp(`${HEADING.replaceAll(".", "\\.")}\\n\\n(?:- [^\\n]*(?:\\n|$))+`);

/** The playbook section that a recorded system prompt has already, of any version. */
export function recordedSection(system: string): string | null {
  return SECTION.exec(system)?.[0].trimEnd() ?? null;
}

/** A recorded system prompt with its playbook section taken out, so that a new one is not a second one. */
export function withoutPlaybook(system: string): string {
  const found = SECTION.exec(system);
  if (!found) return system;
  const before = system.slice(0, found.index).trimEnd();
  const after = system.slice(found.index + found[0].length).trim();
  return [before, after].filter(Boolean).join("\n\n");
}
