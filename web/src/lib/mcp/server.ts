import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpAppCatalog } from "@/lib/mcp/apps/catalog";
import {
  BINDING_META_KEY,
  MCP_APP_MIME_TYPE,
  mcpAppUri,
  VIEW_META_KEY,
} from "@/lib/mcp/apps/types";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { authorizeProject, type DispatchDeps, dispatchOperation } from "@/lib/mcp/dispatch";
import { type McpErrorBody, McpOperationError } from "@/lib/mcp/errors";
import { defaultContentAccessDeps, mayReadContent } from "@/lib/mcp/operations/content-access";
import type { McpOperation, OperationCall, Registry } from "@/lib/mcp/registry";
import { blocksParam, resolveShow } from "@/lib/mcp/show/blocks";
import { cardOwner, newChatToken, type ShowCards } from "@/lib/mcp/show/cards";
import {
  chatParam,
  chatTokenText,
  STAGE_GET_DESCRIPTION,
  STAGE_GET_TITLE,
  STAGE_GET_TOOL,
  stageGetParams,
  stagePinnedText,
  stageView,
  UPDATE_PINNED_DESCRIPTION,
  UPDATE_PINNED_TITLE,
  UPDATE_PINNED_TOOL,
} from "@/lib/mcp/show/stage";
import { stageMeta, toolStage } from "@/lib/mcp/stages";
import { productName, productSlug } from "@/lib/platform/product-name";

/** The server is named by `productSlug()`: "ratel", or the edition's slug. */
export const MCP_SERVER_VERSION = "0.1.0";

/**
 * How the model is told to use this server. Deliberately short: it is prepended
 * to the agent's context on every session, so it should orient and stop. It
 * opens with the edition's product name ("Ratel"), "Ratel" without one.
 */
const INSTRUCTIONS_BODY = `agent context-usage analytics.

Each tool reads or changes one thing about a project. whoami names the project
this credential reaches; most tools default to it.

Results are summarized with row caps. When one sets "truncated": true, narrow the
time window or filters, or follow the cursor a list returns. An empty result
means empty; a surface that is switched off for this caller refuses with
"forbidden" and says which, and get_flag_status lists what is on.

Metrics come from two pipelines and each result names its own "source". Ask the
span tools about latency, errors and individual requests; ask get_cost_by_day and
get_cost_by_tool about tokens and cost, since those are the figures the customer
sees on their own dashboard. Do not add totals from the two together.

Tools that change something say so in their description.`;

/**
 * Added to the instructions with `mcpApps` on, for a client that shows views
 * (lib/mcp/apps/client-views.ts). Plain, not hedged: a hedged line ("where the
 * client supports…") left the model unsure and it restated every row (RW-54).
 */
export const VIEW_INSTRUCTIONS = `This client shows tool results as interactive views. When a result says the
person is looking at it as a view, they already see its data: reply in one or
two lines with the takeaway, and do not list its rows, spans or tables or repeat
its numbers.`;

/**
 * Added after VIEW_INSTRUCTIONS where `show` is listed. Instructions reach the model even where a
 * host loads tools on demand (Claude Code), so this is how it learns of `show` before it needs it.
 */
export const SHOW_INSTRUCTIONS = `To put Ratel figures in front of the person, call show: it draws a card
in the chat. One card per reply at most, and only when the figures are the answer
("how is my agent doing?" -> a health block; "show me that run" -> a run block).`;

/** With cards (`deps.cards`): how a pinned card works. */
export const PIN_INSTRUCTIONS = `The person can pin a card in the side panel. While one is pinned, show
changes it instead of drawing a new card, and its result says so; the chat then gets one line that
points to it. From then on, call update_pinned_card instead: it takes the same blocks, changes the
pinned card and draws nothing in the chat. When nothing is pinned it refuses: call show. Do not
write out what the pinned card shows. The first show of a chat names the chat's token: pass that
same token as chat to every later show and update_pinned_card of the chat.`;

/** The readers show draws, by tool: a tool not bound to its own view points to show. */
const SHOW_READERS: Record<string, string> = {
  get_agent_health: "a health block",
  get_run_summary: "a run block",
  query_monitoring: "a number, chart or table block",
  get_dashboard: "a dashboard block",
  list_agent_cards: "a cards block",
};

export function showHint(block: string): string {
  return `If the person should see this, call show with ${block} instead of writing the figures out; one card per reply.`;
}

/**
 * The one line a bound tool's success adds for a client that shows views, as a
 * second text block: the first block and structuredContent stay byte-identical
 * to the server without views.
 */
export function viewHint(title: string): string {
  return `The person is looking at this result as Ratel's ${title} view. Reply in one or two lines with the takeaway; do not list its rows or repeat its numbers.`;
}

const WHOAMI_TITLE = "Who am I";
const WHOAMI_DESCRIPTION = `Identify the credential calling this server: which project and organization it can reach. Most tools act on a project, and this tells you which one you have.`;

export interface McpServerDeps {
  auth: McpAuthContext;
  registry: Registry;
  /** Resolves the display identity for `whoami`. */
  describeCaller: (auth: McpAuthContext) => Promise<unknown>;
  /** Resolves a project's owning organization, for OAuth membership checks. */
  projectOwner?: DispatchDeps["projectOwner"];
  onOutcome?: DispatchDeps["onOutcome"];
  /** The project's content setting; absent, the stored one. */
  contentOptIn?: DispatchDeps["contentOptIn"];
  /**
   * The MCP Apps views to publish (`mcpApps`). Absent, the server
   * declares no resources and no tool carries a view: exactly the server
   * without the flag.
   */
  apps?: McpAppCatalog;
  /**
   * This app's public origin, written into each view so its console links
   * open here (a local run links to localhost, staging to staging). Absent,
   * views link to the hosted console (mcp-apps/shell/links.ts CONSOLE_ORIGIN).
   */
  consoleOrigin?: string;
  /**
   * The client shows views (it declared the MCP Apps extension). Only then do
   * the instructions and each bound tool's result tell the model that the
   * person already sees the data; a client without views reads what main sends.
   */
  clientRendersViews?: boolean;
  /**
   * Where the cards that show drew live (lib/mcp/show/cards.ts), so one pinned in the side panel
   * can change. Present, `show` changes the pinned card, and the server lists update_pinned_card
   * and the app-only stage_get (lib/mcp/show/stage.ts).
   */
  cards?: ShowCards;
}

/**
 * A dispatch result as an MCP tool result. Its `view` (data only a view reads,
 * OperationResult.view) goes into `_meta["sh.ratel/view"]` alone: hosts give
 * the model content and structuredContent, so both stay byte-identical to the
 * server without views, and the view reads its model from `_meta`.
 */
export function asToolResult(
  payload: unknown,
  isError = false,
  meta?: Record<string, unknown>,
  hint?: string,
) {
  const { view, ...body } = (payload ?? {}) as Record<string, unknown>;
  const resultMeta = view === undefined ? meta : { ...meta, [VIEW_META_KEY]: view };
  const text = { type: "text" as const, text: JSON.stringify(body, null, 2) };
  return {
    content: hint && !isError ? [text, { type: "text" as const, text: hint }] : [text],
    structuredContent: body,
    ...(isError ? { isError: true } : {}),
    ...(resultMeta ? { _meta: resultMeta } : {}),
  };
}

/**
 * A tool's `_meta`: its loop stage (lib/mcp/stages.ts) and, when it is bound
 * to a view, `ui.resourceUri` (MCP Apps). Undefined when there is neither, so
 * an unbound tool is listed exactly as before.
 */
function toolMeta(
  toolId: string,
  apps: McpAppCatalog | undefined,
  appOnly = false,
): Record<string, unknown> | undefined {
  const stage = toolStage(toolId) ? stageMeta(toolId) : undefined;
  if (appOnly) return { ...stage, ui: { visibility: ["app"] } };
  const bound = apps?.boundTool(toolId);
  if (!bound) return stage;
  return { ...stage, ui: { resourceUri: bound.uri } };
}

/** The line a bound tool's result tells the model, naming the view it renders in. */
function resultHint(toolId: string, apps: McpAppCatalog | undefined): string | undefined {
  const bound = apps?.boundTool(toolId);
  if (!bound) return undefined;
  const title = apps!.views.find((view) => view.view === bound.view)?.title ?? bound.view;
  return viewHint(title);
}

/** Which binding a bound tool's result renders with; see lib/mcp/apps/README.md. */
function resultMeta(
  toolId: string,
  apps: McpAppCatalog | undefined,
): Record<string, unknown> | undefined {
  const bound = apps?.boundTool(toolId);
  return bound ? { [BINDING_META_KEY]: { view: bound.view, tool: toolId } } : undefined;
}

/**
 * Publish each view as a `ui://ratel/<view>` resource. Registering one is what
 * makes the SDK answer resources/list and resources/read and declare the
 * resources capability; with no views none of that happens.
 */
function registerViews(
  server: McpServer,
  apps: McpAppCatalog,
  consoleOrigin: string | undefined,
): void {
  for (const view of apps.views) {
    const uri = mcpAppUri(view.view);
    server.registerResource(
      view.view,
      uri,
      {
        title: view.title ?? view.view,
        ...(view.description ? { description: view.description } : {}),
        mimeType: MCP_APP_MIME_TYPE,
      },
      async () => ({
        contents: [
          { uri, mimeType: MCP_APP_MIME_TYPE, text: withConsoleOrigin(view.html, consoleOrigin) },
        ],
      }),
    );
  }
}

/** The name of the <meta> a view reads its console origin from (mcp-apps/shell/links.ts). */
export const CONSOLE_ORIGIN_META = "ratel-console-origin";

/** A view's HTML with this app's origin in its head, for its console links. */
export function withConsoleOrigin(html: string, origin: string | undefined): string {
  if (!origin) return html;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return html;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return html;
  const tag = `<meta name="${CONSOLE_ORIGIN_META}" content="${parsed.origin}">`;
  return html.includes("<head>") ? html.replace("<head>", `<head>${tag}`) : `${tag}${html}`;
}

/**
 * Annotations let a client warn before running something that changes state,
 * and let it parallelize reads. Derived from the operation's own `mutates`
 * declaration so the two cannot disagree.
 *
 * Every write sets `destructiveHint`: the Claude directory asks for it on each
 * tool that modifies or deletes data, and Claude prompts before running one.
 */
function annotationsFor(operation: McpOperation) {
  return operation.mutates
    ? { title: operation.title, readOnlyHint: false, destructiveHint: true, idempotentHint: false }
    : { title: operation.title, readOnlyHint: true };
}

/**
 * Expose every operation as its own MCP tool.
 *
 * An earlier revision put three meta-tools in front of the registry and made
 * the agent discover operations at runtime. That is the right shape for a large
 * federated catalog, which is the problem Ratel solves for customers, but it is
 * the wrong shape here: thirty-one tools is an ordinary number that every MCP
 * client renders in a tool picker and every model is trained to choose from.
 * The indirection cost a round trip per call, hid the surface behind three
 * opaque verbs, and asked a customer to learn Ratel's retrieval model before
 * they could read their own traces.
 *
 * The registry stays: it is what makes the contract test and a single dispatch
 * pipeline possible. Only the façade changed, which is why this swap touched
 * one file.
 */
export function createRatelMcpServer(deps: McpServerDeps): McpServer {
  const shownAsViews =
    deps.clientRendersViews === true && deps.apps !== undefined && deps.apps.views.length > 0;
  const showListed = shownAsViews && deps.apps?.boundTool(SHOW_TOOL) !== undefined;
  const hintFor = (toolId: string) =>
    !shownAsViews
      ? undefined
      : (resultHint(toolId, deps.apps) ??
        (showListed && SHOW_READERS[toolId] ? showHint(SHOW_READERS[toolId]) : undefined));
  const viewInstructions = showListed
    ? `${VIEW_INSTRUCTIONS}\n\n${SHOW_INSTRUCTIONS}${deps.cards ? `\n\n${PIN_INSTRUCTIONS}` : ""}`
    : VIEW_INSTRUCTIONS;
  const server = new McpServer(
    { name: productSlug(), version: MCP_SERVER_VERSION },
    {
      capabilities: { tools: {} },
      instructions: shownAsViews
        ? `${productName()}: ${INSTRUCTIONS_BODY}\n\n${viewInstructions}`
        : `${productName()}: ${INSTRUCTIONS_BODY}`,
    },
  );

  const whoamiMeta = toolMeta("whoami", deps.apps);
  server.registerTool(
    "whoami",
    {
      title: WHOAMI_TITLE,
      description: WHOAMI_DESCRIPTION,
      inputSchema: z.object({}),
      annotations: { title: WHOAMI_TITLE, readOnlyHint: true },
      ...(whoamiMeta ? { _meta: whoamiMeta } : {}),
    },
    async () => {
      const identity = await deps.describeCaller(deps.auth);
      return asToolResult(
        { ok: true, ...(identity as Record<string, unknown>) },
        false,
        resultMeta("whoami", deps.apps),
        hintFor("whoami"),
      );
    },
  );

  for (const operation of deps.registry.values()) {
    if (operation.appOnly && !deps.apps?.views.length) continue;
    // With cards, registerShow lists show.
    if (operation.id === SHOW_TOOL && deps.cards) continue;
    // A tool for views alone (`show`): only where its view is drawn.
    if (operation.viewsOnly && !(shownAsViews && deps.apps?.boundTool(operation.id))) continue;
    const meta = toolMeta(operation.id, deps.apps, operation.appOnly);
    server.registerTool(
      operation.id,
      {
        title: operation.title,
        description: operation.description,
        inputSchema: operation.params,
        annotations: annotationsFor(operation),
        // Each staged tool publishes its loop stage from lib/mcp/stages.ts,
        // and a tool bound to a view its ui.resourceUri (lib/mcp/apps).
        ...(meta ? { _meta: meta } : {}),
      },
      async (args: Record<string, unknown>) => {
        // Params are re-validated inside dispatch. The SDK has already checked
        // them against the same schema, but dispatch is also the seam the tests
        // and any future transport go through, so it stays authoritative.
        const result = await dispatchOperation(operation.id, args ?? {}, {
          registry: deps.registry,
          auth: deps.auth,
          projectOwner: deps.projectOwner,
          onOutcome: deps.onOutcome,
          contentOptIn: deps.contentOptIn,
          // A view's own reads only for a client that shows views (lib/mcp/apps/client-views.ts); an
          // app-only tool is only ever called by a view.
          forView:
            shownAsViews &&
            (operation.appOnly === true || deps.apps?.boundTool(operation.id) !== undefined),
        });
        return asToolResult(
          result,
          !result.ok,
          resultMeta(operation.id, deps.apps),
          hintFor(operation.id),
        );
      },
    );
  }

  // `show` with cards, listed only to a client that shows views.
  const showView = shownAsViews && deps.cards ? deps.apps?.boundTool(SHOW_TOOL) : undefined;
  const showOperation = deps.registry.get(SHOW_TOOL);
  if (showView && showOperation && deps.cards)
    registerShow(server, { ...deps, cards: deps.cards }, showView.uri, showOperation);

  if (deps.apps && deps.apps.views.length > 0) registerViews(server, deps.apps, deps.consoleOrigin);

  return server;
}

const SHOW_TOOL = "show";

/**
 * The `show` operation (operations/show.ts) where the person can pin a card in the side panel.
 * Each card is a row (lib/mcp/show/cards.ts) that its view, once pinned, reads with the app-only
 * stage_get. One rule, the server's: while a card is pinned, show changes it and the chat gets one
 * line that points to it; otherwise show draws a new card. The model knows nothing of rows. Each
 * block is read through dispatch, as the caller (blocks.ts), which checks the project first.
 */
function registerShow(
  server: McpServer,
  deps: McpServerDeps & { cards: ShowCards },
  uri: string,
  show: McpOperation,
): void {
  const cards = deps.cards;
  // Whose cards a call reaches now: a key that lost its content access reaches no card of before.
  const ownerNow = async () => {
    const { auth } = deps;
    if (auth.kind === "oauth") return cardOwner(auth, true);
    const { projectId } = auth;
    const { contentOptIn = defaultContentAccessDeps.contentOptIn } = deps;
    return cardOwner(auth, await mayReadContent({ auth, projectId }, { contentOptIn }));
  };
  const params = z.object({
    projectId: z.string().optional().describe("Default: the project of the credential."),
    title: z.string().max(80).optional().describe("One line above the blocks."),
    blocks: blocksParam,
    chat: chatParam,
  });
  const projectOf = (given: string | undefined) =>
    given ?? (deps.auth as { projectId?: string }).projectId ?? "";
  const callerFor =
    (given: string | undefined): OperationCall =>
    (operationId, callArgs, options = {}) =>
      dispatchOperation(operationId, given ? { ...callArgs, projectId: given } : callArgs, {
        registry: deps.registry,
        auth: deps.auth,
        projectOwner: deps.projectOwner,
        contentOptIn: deps.contentOptIn,
        ...(options.forView ? { forView: true } : {}),
      });
  const reaches = async (projectId: string) => {
    if (deps.auth.kind !== "oauth") return true;
    if (!deps.projectOwner) return false;
    try {
      await authorizeProject(deps.auth, { projectId, organizationId: null }, deps.projectOwner);
      return true;
    } catch {
      return false;
    }
  };
  const notPinned = () =>
    asToolResult(
      {
        ok: false,
        error: "not_found",
        reason: "not_pinned",
        message:
          "No card of this chat is pinned in the side panel now (pass the chat token that this chat's first show named). Call show: it draws a card in the chat.",
      },
      true,
    );

  // One outcome per call of the model, as dispatch reports every other tool's; the block reads
  // inside it report none.
  const reported =
    <T extends { isError?: boolean; structuredContent?: unknown }>(
      operationId: string,
      run: (args: Record<string, unknown>) => Promise<T>,
    ) =>
    async (args: Record<string, unknown>): Promise<T> => {
      const startedAt = Date.now();
      const answer = await run(args);
      const error = (answer.structuredContent as { error?: McpErrorBody["error"] } | undefined)
        ?.error;
      deps.onOutcome?.({
        operationId,
        code: answer.isError ? (error ?? "internal") : "ok",
        durationMs: Date.now() - startedAt,
        mutates: true,
        truncated: false,
      });
      return answer;
    };

  server.registerTool(
    SHOW_TOOL,
    {
      title: show.title,
      description: show.description,
      inputSchema: params,
      // It writes the card it draws.
      annotations: { title: show.title, readOnlyHint: false, destructiveHint: false },
      _meta: { ui: { resourceUri: uri } },
    },
    reported(SHOW_TOOL, async (args) => {
      const parsed = params.safeParse(args ?? {});
      if (!parsed.success) return invalidBlocks(parsed.error);
      const projectId = projectOf(parsed.data.projectId);
      const owner = await ownerNow();
      return withBlockErrors(async () => {
        // The blocks first: reading them checks that the caller reaches the project.
        const outcome = await resolveShow(parsed.data, callerFor(parsed.data.projectId), projectId);
        const content = {
          projectId,
          title: parsed.data.title ?? null,
          blocks: outcome.blocks,
          lines: outcome.lines,
        };
        // A call without the chat's token is a chat's first: no card of it is pinned yet.
        const given = parsed.data.chat;
        const chat = given ?? newChatToken();
        const pinned = given ? await cards.pinned(owner, given) : null;
        const changed = pinned ? await cards.set(owner, pinned.id, content) : null;
        const card = changed ?? (await cards.open(owner, chat, content));
        const toPanel = changed !== null;
        const text = toPanel ? stagePinnedText(card) : outcome.summary;
        return {
          content: [{ type: "text" as const, text: `${text}\n\n${chatTokenText(chat)}` }],
          structuredContent: {
            ok: true,
            data: {
              title: content.title,
              summary: outcome.summary,
              chat,
              ...(toPanel ? { pinned: true } : {}),
            },
          },
          _meta: {
            [BINDING_META_KEY]: { view: SHOW_TOOL, tool: SHOW_TOOL },
            [VIEW_META_KEY]: { ...stageView(card), ...(toPanel ? { pinnedTo: true } : {}) },
          },
        };
      });
    }),
  );

  server.registerTool(
    UPDATE_PINNED_TOOL,
    {
      title: UPDATE_PINNED_TITLE,
      description: UPDATE_PINNED_DESCRIPTION,
      inputSchema: params,
      annotations: { title: UPDATE_PINNED_TITLE, readOnlyHint: false, destructiveHint: false },
    },
    reported(UPDATE_PINNED_TOOL, async (args) => {
      const parsed = params.safeParse(args ?? {});
      if (!parsed.success) return invalidBlocks(parsed.error);
      const projectId = projectOf(parsed.data.projectId);
      const owner = await ownerNow();
      const pinned = parsed.data.chat ? await cards.pinned(owner, parsed.data.chat) : null;
      if (!pinned) return notPinned();
      return withBlockErrors(async () => {
        const outcome = await resolveShow(parsed.data, callerFor(parsed.data.projectId), projectId);
        const card = await cards.set(owner, pinned.id, {
          projectId,
          title: parsed.data.title ?? null,
          blocks: outcome.blocks,
          lines: outcome.lines,
        });
        if (!card) return notPinned();
        return {
          content: [{ type: "text" as const, text: stagePinnedText(card) }],
          structuredContent: { ok: true, data: { title: card.title, summary: outcome.summary } },
        };
      });
    }),
  );

  server.registerTool(
    STAGE_GET_TOOL,
    {
      title: STAGE_GET_TITLE,
      description: STAGE_GET_DESCRIPTION,
      inputSchema: stageGetParams,
      annotations: { title: STAGE_GET_TITLE, readOnlyHint: true },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args: Record<string, unknown>) => {
      const parsed = stageGetParams.safeParse(args ?? {});
      if (!parsed.success) return invalidBlocks(parsed.error);
      const { stageId, shownAs, since } = parsed.data;
      const owner = await ownerNow();
      const found = await cards.get(owner, stageId);
      // A person reads a card only while they reach its project.
      if (!found || !(await reaches(found.projectId)))
        return asToolResult(
          { ok: false, error: "not_found", message: `No card ${stageId}.` },
          true,
        );
      if (shownAs) await cards.shown(owner, stageId, shownAs);
      const card = found;
      const changed = card.version > (since ?? 0);
      return {
        content: [
          {
            type: "text" as const,
            text: `Card ${card.id}, version ${card.version}${changed ? "" : ", unchanged"}.`,
          },
        ],
        structuredContent: { ok: true, data: { stageId: card.id, version: card.version, changed } },
        ...(changed ? { _meta: { [VIEW_META_KEY]: stageView(card) } } : {}),
      };
    },
  );
}

function invalidBlocks(error: z.ZodError) {
  return asToolResult(
    {
      ok: false,
      error: "invalid_params",
      message: "One or more blocks are invalid.",
      details: error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    },
    true,
  );
}

/** A block that fails fails the call, as the error body of the operation it read. */
async function withBlockErrors<T>(run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    // A block's refusal names the block (blocks.ts), as the show operation answers it.
    if (error instanceof McpOperationError) {
      return asToolResult(
        { ok: false, error: error.code, message: error.message, ...error.detail },
        true,
      );
    }
    throw error;
  }
}
