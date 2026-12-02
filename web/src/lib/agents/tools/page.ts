import { type ToolSet, tool } from "ai";
import { z } from "zod";
import {
  type UiCommandInput,
  type UiCommandStore,
  type UiOutcome,
  type UiWaitDeps,
  uiCommandRefusal,
  waitForUiResult,
} from "@/lib/agents/page/commands";
import { type PageContext, projectPagePath, savingOperationOf } from "@/lib/agents/page/context";
import type { AgentThread } from "@/lib/agents/threads/types";
import type { AgentToolCall, AgentToolset } from "./toolset";

/**
 * The agent's page tools (plan decision page-context-and-ui-tools), offered only in an interactive
 * thread: read the page now, go to a page of the project, focus an element, pin a comment on one,
 * and run an action that the page declared. Each one is a UI command (`page/commands.ts`) that the
 * member's browser runs; the tool answers what came of it and the page after it. They change only
 * what the member sees, so they are `read` class and need no approval. A page action that saves
 * data never runs in the browser: it goes to its MCP operation (the one the server's list names
 * for it, `SAVING_PAGE_ACTIONS`) behind the member's inline approval, as any `act` call of the
 * run.
 */

export const PAGE_TOOL_IDS = [
  "read_page",
  "go_to_page",
  "focus_element",
  "pin_comment",
  "run_page_action",
] as const;

export type PageToolsContext = {
  thread: AgentThread;
  runJobId: string;
  store: UiCommandStore;
  wait: Omit<UiWaitDeps, "store">;
  /** The page context of the member's latest message that has one. */
  latestPage(): Promise<PageContext | null>;
  /** The inline approval of an `act` call (`threads/approvals.ts`), for a saving page action. */
  awaitApproval(call: AgentToolCall): Promise<unknown>;
};

/**
 * The toolset with the page tools beside the others. It is unchanged outside an interactive
 * thread, and in an interactive thread whose member sent no page (an ask through MCP has no
 * browser): a page tool there could only wait for a page that is not there.
 */
export async function withPageTools(
  toolset: AgentToolset,
  context: PageToolsContext,
): Promise<AgentToolset> {
  if (context.thread.mode !== "interactive") return toolset;
  if (!(await context.latestPage())) return toolset;
  return {
    ...toolset,
    tools: { ...toolset.tools, ...buildPageTools(toolset, context) },
    riskOf: (id) =>
      (PAGE_TOOL_IDS as readonly string[]).includes(id) ? "read" : toolset.riskOf(id),
  };
}

function buildPageTools(toolset: AgentToolset, context: PageToolsContext): ToolSet {
  const { thread } = context;
  // The page the browser reported last, newer than the message's.
  let reported: PageContext | null = null;
  const page = async () => reported ?? (await context.latestPage());

  async function command(input: UiCommandInput): Promise<UiOutcome | unknown> {
    const current = await page();
    const refused = uiCommandRefusal(input, current, thread.projectId);
    if (refused) return { isError: true, error: "refused", message: refused };
    if (input.kind === "run_page_action") {
      // The server's list says which action saves and through which operation, not the browser.
      const operationId = savingOperationOf(input.target);
      if (operationId) return saveThrough(operationId, input.params);
    }
    const created = await context.store.create({
      ...input,
      threadId: thread.id,
      projectId: thread.projectId,
      runJobId: context.runJobId,
    });
    const outcome = await waitForUiResult(created, thread.projectId, {
      ...context.wait,
      store: context.store,
    });
    if ("ok" in outcome && outcome.page) reported = outcome.page;
    return outcome;
  }

  /**
   * A saving page action: its MCP operation, behind the member's approval. The call passes the
   * same secret filter as an `invoke_tool` call, so no secret is kept with the approval.
   */
  async function saveThrough(operationId: string, params: Record<string, unknown>) {
    if (!toolset.registry.get(operationId)) {
      return {
        isError: true,
        error: "refused",
        message: `${operationId} is not available to the agent in this project.`,
      };
    }
    return context.awaitApproval({ operationId, args: toolset.dropSecrets(operationId, params) });
  }

  return {
    read_page: tool({
      description:
        "Read the page the member looks at now: the page, its time range and filters, what is in view, the elements you can focus, and the actions it declares.",
      inputSchema: z.object({}),
      execute: () => command({ kind: "read_page", target: null, params: {} }),
    }),
    go_to_page: tool({
      description:
        "Open another page of this project in the member's browser, with its query string (for example /project/<id>/explore?range=7d). Only this project's pages.",
      inputSchema: z.object({ path: z.string().min(1).max(2_000) }),
      // The command holds the path as the parser resolves it; a refused path stays as written.
      execute: ({ path }) =>
        command({
          kind: "go_to_page",
          target: projectPagePath(path, thread.projectId) ?? path,
          params: {},
        }),
    }),
    focus_element: tool({
      description:
        "Scroll the page to one element and highlight it, by its anchor (from read_page, such as widget:<id> or filters).",
      inputSchema: z.object({ anchor: z.string().min(1).max(120) }),
      execute: ({ anchor }) => command({ kind: "focus_element", target: anchor, params: {} }),
    }),
    pin_comment: tool({
      description:
        "Pin a short comment on one element of the page, by its anchor. It stays until the member dismisses it.",
      inputSchema: z.object({
        anchor: z.string().min(1).max(120),
        text: z.string().min(1).max(500),
      }),
      execute: ({ anchor, text }) =>
        command({ kind: "pin_comment", target: anchor, params: { text } }),
    }),
    run_page_action: tool({
      description:
        "Run one action that the page declares (read_page lists them, with their params), such as set_time_range or set_filter. An action that saves data waits for the member's approval.",
      inputSchema: z.object({
        actionId: z.string().min(1).max(80),
        params: z.record(z.string(), z.unknown()).default({}),
      }),
      execute: ({ actionId, params }) =>
        command({ kind: "run_page_action", target: actionId, params }),
    }),
  };
}
