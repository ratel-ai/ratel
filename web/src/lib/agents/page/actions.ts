import { type AgentAccessDeps, authorizeAgent, visibleThread } from "@/lib/agents/threads/actions";
import type { ThreadStore } from "@/lib/agents/threads/store";
import { parseProjectUuid } from "@/lib/console/scope/cookie";
import type { UiCommand, UiCommandStore } from "./commands";
import { parsePageContext } from "./context";

/**
 * The browser's side of the UI command channel (`commands.ts`): the member's open page takes the
 * pending commands of its interactive thread and writes each one's result. Only the thread's
 * member reaches them. These run on the page only, so they have no MCP operation: an MCP client
 * has no page to run a command on.
 */

export interface PageCommandDeps extends AgentAccessDeps {
  threads: Pick<ThreadStore, "getThread">;
  commands: Pick<UiCommandStore, "listPending" | "get" | "finish">;
}

export type PageCommandView = Pick<UiCommand, "id" | "kind" | "target" | "params">;

const INVALID = { ok: false, error: "The page command request is invalid." } as const;
const MISSING = { ok: false, error: "This thread does not exist." } as const;
const MAX_NOTE = 500;

/** The pending commands of the member's interactive thread, oldest first. */
export async function listPageCommands(
  raw: unknown,
  deps: PageCommandDeps,
): Promise<{ ok: true; commands: PageCommandView[] } | { ok: false; error: string }> {
  const found = await interactiveThread(raw, deps);
  if (!found.ok) return found;
  const pending = await deps.commands.listPending(found.threadId);
  return {
    ok: true,
    commands: pending.map(({ id, kind, target, params }) => ({ id, kind, target, params })),
  };
}

/** The page's result of one command: done with the page after it, or failed with a reason. */
export async function finishPageCommand(
  raw: unknown,
  deps: PageCommandDeps,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const found = await interactiveThread(raw, deps);
  if (!found.ok) return found;
  const input = record(raw);
  const commandId = uuidOf(input.commandId);
  if (!commandId) return INVALID;
  const command = await deps.commands.get(commandId);
  if (!command || command.threadId !== found.threadId) return MISSING;
  const note = typeof input.note === "string" ? input.note.slice(0, MAX_NOTE) : undefined;
  const page = parsePageContext(input.page, found.projectId);
  const finished = await deps.commands.finish(
    commandId,
    input.ok === true
      ? { ok: true, result: { ...(note ? { note } : {}), ...(page ? { page } : {}) } }
      : {
          ok: false,
          error:
            typeof input.error === "string" && input.error
              ? input.error.slice(0, MAX_NOTE)
              : "The page could not do it.",
        },
  );
  return finished ? { ok: true } : { ok: false, error: "This command is over already." };
}

async function interactiveThread(
  raw: unknown,
  deps: PageCommandDeps,
): Promise<{ ok: true; threadId: string; projectId: string } | { ok: false; error: string }> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  const threadId = uuidOf(input.threadId);
  if (!threadId) return INVALID;
  const thread = await visibleThread({ store: deps.threads }, threadId, access.subject);
  if (!thread || thread.mode !== "interactive") return MISSING;
  return { ok: true, threadId, projectId: access.subject.projectId };
}

function record(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
}

function uuidOf(raw: unknown): string | null {
  return typeof raw === "string" ? parseProjectUuid(raw) : null;
}
