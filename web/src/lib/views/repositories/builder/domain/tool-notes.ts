import type { SandboxToolNote, SandboxToolSource } from "@/lib/contracts/sandbox-builder";

const SOURCES: ReadonlySet<string> = new Set<SandboxToolSource>(["code", "recorded", "generated"]);
const MAX_NOTE_CHARS = 2_000;

/**
 * The builder's tool notes the core keeps: only notes of the agent's tools, the first of each
 * tool, its text cut to 2 000 characters. An unknown source is the model's: the simulate route
 * answers any tool.
 */
export function keptToolNotes(
  notes: readonly SandboxToolNote[],
  toolNames: readonly string[],
): SandboxToolNote[] {
  const known = new Set(toolNames);
  const seen = new Set<string>();
  return notes.flatMap((note): SandboxToolNote[] => {
    if (typeof note?.name !== "string" || !known.has(note.name) || seen.has(note.name)) return [];
    seen.add(note.name);
    const source = SOURCES.has(note.source) ? note.source : "generated";
    const text = typeof note.notes === "string" ? note.notes.slice(0, MAX_NOTE_CHARS) : "";
    return [{ name: note.name, source, notes: text }];
  });
}
