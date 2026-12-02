import { and, asc, eq } from "drizzle-orm";
import { agentUiCommands } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
import { type PageContext, pageIdentity, parsePageContext, projectPagePath } from "./context";

/**
 * The UI command channel of an interactive thread (plan decision page-context-and-ui-tools). The
 * run is a server job and the page is in the browser: the agent's page tools write a command, the
 * member's browser takes it through its polling, runs it on the page and writes the result with
 * the page context after it. The run waits for the result, a short time only: with no browser
 * there, the command expires and the agent says so.
 *
 * Only these kinds exist, and each is checked before it is written: a route of the member's
 * project (on the path as the URL parser resolves it, `projectPagePath`), an element anchor, an action that the page declared with its declared params. There is
 * no kind for a free script.
 */

export const UI_COMMAND_KINDS = [
  "read_page",
  "go_to_page",
  "focus_element",
  "pin_comment",
  "run_page_action",
] as const;
export type UiCommandKind = (typeof UI_COMMAND_KINDS)[number];

export type UiCommandStatus = "pending" | "done" | "failed" | "expired";

export type UiCommandInput = {
  kind: UiCommandKind;
  /** A path (`go_to_page`), an anchor (`focus_element`, `pin_comment`) or an action id. */
  target: string | null;
  params: Record<string, unknown>;
};

export type UiCommand = UiCommandInput & {
  id: string;
  threadId: string;
  projectId: string;
  runJobId: string | null;
  status: UiCommandStatus;
  /** The browser's answer: a short note, and the page context after the command. */
  result: { note?: string; page?: PageContext } | null;
  error: string | null;
  createdAt: Date;
};

export interface UiCommandStore {
  create(
    input: UiCommandInput & { threadId: string; projectId: string; runJobId: string },
  ): Promise<UiCommand>;
  get(id: string): Promise<UiCommand | null>;
  /** The pending commands of a thread, oldest first: what the browser runs next. */
  listPending(threadId: string): Promise<UiCommand[]>;
  /** End a pending command; false when it is no longer pending. */
  finish(
    id: string,
    outcome: { ok: true; result: UiCommand["result"] } | { ok: false; error: string },
  ): Promise<boolean>;
  expire(id: string): Promise<boolean>;
}

const ANCHOR = /^[a-z][a-z0-9-]*(:[A-Za-z0-9._-]{1,100})?$/;
const MAX_COMMENT = 500;
const MAX_PARAM = 1_000;

/**
 * Why a command may not be written, or null when it may. `page` is the page context the run knows
 * last: an action must be one it declared, with its declared params.
 */
export function uiCommandRefusal(
  command: UiCommandInput,
  page: PageContext | null,
  projectId: string,
): string | null {
  switch (command.kind) {
    case "read_page":
      return null;
    case "go_to_page": {
      const path = command.target ?? "";
      if (projectPagePath(path, projectId)) return null;
      // A plain path of another place gets the clearer answer.
      const pathname = path.split(/[?#]/)[0] ?? "";
      return /^\/[A-Za-z0-9/_-]*$/.test(pathname) && !pageIdentity(pathname, projectId)
        ? "That page is outside this project. Only this project's pages can be opened."
        : "Give a path of this project's console, such as /project/<id>/explore.";
    }
    case "focus_element":
    case "pin_comment": {
      const anchor = command.target ?? "";
      if (!ANCHOR.test(anchor)) return "Give an element anchor of the page, such as widget:<id>.";
      if (page?.anchors && !page.anchors.includes(anchor)) {
        return `The page has no element ${anchor}. Its elements: ${page.anchors.join(", ") || "none"}.`;
      }
      if (command.kind === "pin_comment") {
        const text = command.params.text;
        if (typeof text !== "string" || !text.trim() || text.length > MAX_COMMENT) {
          return `A comment has 1 to ${MAX_COMMENT} characters.`;
        }
      }
      return null;
    }
    case "run_page_action": {
      const action = page?.actions?.find((entry) => entry.id === command.target);
      if (!action) {
        const declared = page?.actions?.map((entry) => entry.id).join(", ");
        return `The page did not declare the action ${command.target ?? ""}. ${declared ? `Its actions: ${declared}.` : "It declares no action."}`;
      }
      const allowed = Object.keys(action.params ?? {});
      const unknown = Object.keys(command.params).filter((name) => !allowed.includes(name));
      if (unknown.length > 0) {
        return `The action ${action.id} takes no param ${unknown.join(", ")}. Its params: ${allowed.join(", ") || "none"}.`;
      }
      const long = Object.values(command.params).some(
        (value) => JSON.stringify(value ?? null).length > MAX_PARAM,
      );
      return long ? "A param of a page action is too long." : null;
    }
  }
}

/** What the run reads back: the result for the agent, and the page context after it. */
export type UiOutcome =
  | { ok: true; note?: string; page?: PageContext }
  | { isError: true; error: "refused" | "failed" | "no_browser"; message: string };

export type UiWaitDeps = {
  store: UiCommandStore;
  heartbeat(): Promise<void>;
  timeoutMs: number;
  pollMs: number;
  sleep(ms: number): Promise<void>;
  now(): number;
};

export const UI_TIMEOUT_MS = 20_000;
export const UI_POLL_MS = 400;
/** The waiting run writes its heartbeat this often, not at each poll. */
const UI_HEARTBEAT_MS = 30_000;

/** Wait for the browser's result of a command; expire it when no browser answered in time. */
export async function waitForUiResult(
  command: UiCommand,
  projectId: string,
  deps: UiWaitDeps,
): Promise<UiOutcome> {
  const deadline = deps.now() + deps.timeoutMs;
  let lastBeat: number | null = null;
  while (true) {
    const current = await deps.store.get(command.id);
    if (current && current.status === "done") {
      const page = current.result?.page ? parsePageContext(current.result.page, projectId) : null;
      return {
        ok: true,
        ...(current.result?.note ? { note: current.result.note } : {}),
        ...(page ? { page } : {}),
      };
    }
    if (current && current.status === "failed") {
      return {
        isError: true,
        error: "failed",
        message: current.error ?? "The page could not do it.",
      };
    }
    if (deps.now() >= deadline && (await deps.store.expire(command.id))) {
      return {
        isError: true,
        error: "no_browser",
        message:
          "No page answered in time: the member may have closed or left the page. Nothing changed on the page. Tell the member.",
      };
    }
    if (lastBeat === null || deps.now() - lastBeat >= UI_HEARTBEAT_MS) {
      await deps.heartbeat();
      lastBeat = deps.now();
    }
    await deps.sleep(deps.pollMs);
  }
}

type Db = ReturnType<typeof getDb>;
type Row = typeof agentUiCommands.$inferSelect;

export function createDrizzleUiCommandStore(db: Db): UiCommandStore {
  return {
    async create(input) {
      const [row] = await db
        .insert(agentUiCommands)
        .values({
          threadId: input.threadId,
          projectId: input.projectId,
          runJobId: input.runJobId,
          kind: input.kind,
          target: input.target,
          params: input.params,
        })
        .returning();
      return toCommand(row as Row);
    },

    async get(id) {
      const [row] = await db.select().from(agentUiCommands).where(eq(agentUiCommands.id, id));
      return row ? toCommand(row) : null;
    },

    async listPending(threadId) {
      const rows = await db
        .select()
        .from(agentUiCommands)
        .where(and(eq(agentUiCommands.threadId, threadId), eq(agentUiCommands.status, "pending")))
        .orderBy(asc(agentUiCommands.createdAt), asc(agentUiCommands.id));
      return rows.map(toCommand);
    },

    async finish(id, outcome) {
      const rows = await db
        .update(agentUiCommands)
        .set({
          status: outcome.ok ? "done" : "failed",
          ...(outcome.ok ? { result: outcome.result } : { error: outcome.error }),
          doneAt: new Date(),
        })
        .where(and(eq(agentUiCommands.id, id), eq(agentUiCommands.status, "pending")))
        .returning({ id: agentUiCommands.id });
      return rows.length > 0;
    },

    async expire(id) {
      const rows = await db
        .update(agentUiCommands)
        .set({ status: "expired", doneAt: new Date() })
        .where(and(eq(agentUiCommands.id, id), eq(agentUiCommands.status, "pending")))
        .returning({ id: agentUiCommands.id });
      return rows.length > 0;
    },
  };
}

function toCommand(row: Row): UiCommand {
  return {
    id: row.id,
    threadId: row.threadId,
    projectId: row.projectId,
    runJobId: row.runJobId,
    kind: row.kind as UiCommandKind,
    target: row.target,
    params: row.params as Record<string, unknown>,
    status: row.status as UiCommandStatus,
    result: row.result as UiCommand["result"],
    error: row.error,
    createdAt: row.createdAt,
  };
}
