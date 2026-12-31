import assert from "node:assert/strict";
import { test } from "node:test";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import { buildMcpAppCatalog } from "@/lib/mcp/apps/catalog";
import { BINDING_META_KEY, type McpAppView, VIEW_META_KEY } from "@/lib/mcp/apps/types";
import { buildRequestRegistry } from "@/lib/mcp/operations";
import { buildRegistry, type McpOperation } from "@/lib/mcp/registry";
import { SHOW_CARD_PINNED_MS, type ShowCardsDb, showCardsIn } from "@/lib/mcp/show/cards";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { McpAuthContext } from "./auth";
import {
  createRatelMcpServer,
  PIN_INSTRUCTIONS,
  SHOW_INSTRUCTIONS,
  showHint,
  viewHint,
} from "./server";
import { SingleMessageTransport } from "./transport";

/**
 * RW-47: a view's own model (OperationResult.view) never reaches the model.
 * For every tool a view binds, the result's content and
 * structuredContent are byte-identical with `mcpApps` on and off; with
 * it on, `_meta` carries the view under `sh.ratel/view`. RW-48: flag on, a
 * success adds one line after them, as its own text block, saying a view may
 * be showing the data; the data block itself is untouched.
 *
 * Each operation keeps its real id and registration but answers from a stub
 * that returns a `view` whenever it renders for one (the worst case: in the
 * registry only get_trace, get_session, get_run_summary and
 * get_trace_conversation do). That the real operations return the same `data`
 * with forView is pinned in their own tests (observability, runs, ship).
 */
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT = "22222222-2222-4222-8222-222222222222";
const ORG = "33333333-3333-4333-8333-333333333333";
const auth: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

// The server binds any tool a view names, not show's alone: a stand-in view binds two readers, and
// show's own view binds show. This test pins the server, not the views' HTML.
const VIEWS: McpAppView[] = [
  { view: "list", title: "List", bindings: [{ tool: "list_traces" }, { tool: "whoami" }] },
  { view: "show", title: "Ratel card", bindings: [{ tool: "show" }] },
].map((view) => ({
  ...view,
  html: `<!doctype html><html><head></head><body>${view.view}</body></html>`,
}));
const BOUND = VIEWS.flatMap((view) => view.bindings.map((binding) => binding.tool));

const VIEW_MODEL = { kind: "session_chat", chat: { turns: [{ text: "x".repeat(2000) }] } };

function stubbed(operation: McpOperation): McpOperation {
  return {
    ...operation,
    scope: "none",
    params: z.object({}).passthrough(),
    execute: async (ctx) => ({
      data: { tool: operation.id, rows: [{ id: 1, name: "a" }] },
      truncated: true,
      hint: "next",
      ...(ctx.forView ? { view: VIEW_MODEL } : {}),
    }),
  };
}

// Every tool behind any flag, as the app catalog checks its bindings (`apps/load.ts`).
const registry = buildRegistry(
  [
    ...buildRequestRegistry({
      evals: true,
    }).values(),
  ].map(stubbed),
);
const catalog = buildMcpAppCatalog(VIEWS, new Set(["whoami", ...registry.keys()]));
// A tool for views alone (`show`) is not listed with the flag off or to a client without views, so
// it has no answer there to match: operations/show.test.ts covers it.
const MATCHED = BOUND.filter((tool) => registry.get(tool)?.viewsOnly !== true);

async function callTool(flagOn: boolean, name: string, clientRendersViews = true) {
  const server = createRatelMcpServer({
    auth,
    registry,
    describeCaller: async () => ({ projectId: PROJECT }),
    ...(flagOn ? { apps: catalog, clientRendersViews } : {}),
  });
  const transport = new SingleMessageTransport();
  await server.connect(transport);
  const [response] = (await transport.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: {} },
  } as JSONRPCMessage)) as unknown as Array<{
    result: {
      content: Array<{ type: string; text: string }>;
      structuredContent: unknown;
      _meta?: Record<string, unknown>;
    };
  }>;
  await server.close();
  return response.result;
}

for (const tool of MATCHED) {
  test(`${tool}: content and structuredContent are byte-identical flag on and off; the view rides in _meta`, async () => {
    const off = await callTool(false, tool);
    const on = await callTool(true, tool);

    const title = VIEWS.find((view) => view.bindings.some((binding) => binding.tool === tool))!
      .title!;
    assert.equal(off.content.length, 1);
    assert.equal(
      JSON.stringify(on.content[0]),
      JSON.stringify(off.content[0]),
      "the data block is byte-identical",
    );
    assert.deepEqual(
      on.content.slice(1),
      [{ type: "text", text: viewHint(title) }],
      "flag on, a client that shows views: one line after it",
    );
    const plain = await callTool(true, tool, false);
    assert.equal(
      JSON.stringify(plain.content),
      JSON.stringify(off.content),
      "flag on, a client without views: main's content",
    );
    assert.equal(JSON.stringify(on.structuredContent), JSON.stringify(off.structuredContent));
    assert.ok(
      !JSON.stringify([on.content, on.structuredContent]).includes("session_chat"),
      "the view model is not in what the model reads",
    );

    assert.equal(off._meta, undefined, "flag off: no _meta on the result");
    assert.equal((on._meta?.[BINDING_META_KEY] as { tool?: string } | undefined)?.tool, tool);
    if (tool !== "whoami") assert.deepEqual(on._meta?.[VIEW_META_KEY], VIEW_MODEL);
  });
}

test("flag on, a client that does not show views: no view read and no view payload, only the binding", async () => {
  for (const tool of MATCHED.filter((id) => id !== "whoami")) {
    const plain = await callTool(true, tool, false);
    assert.equal(
      plain._meta?.[VIEW_META_KEY],
      undefined,
      `${tool}: forView only for a client that shows views`,
    );
    assert.equal((plain._meta?.[BINDING_META_KEY] as { tool?: string } | undefined)?.tool, tool);
  }
});

test("an unbound tool never renders for a view, so it gets no view either way", async () => {
  const unbound = [...registry.keys()].find(
    (id) => !BOUND.includes(id) && !registry.get(id)!.appOnly,
  )!;
  const on = await callTool(true, unbound);
  assert.equal(on._meta, undefined);
  assert.equal(on.content.length, 1, "no view hint");
  assert.equal(
    JSON.stringify(on.structuredContent),
    JSON.stringify(await callTool(false, unbound).then((r) => r.structuredContent)),
  );
});

test("the view hint is one host-neutral line naming the view", () => {
  for (const view of VIEWS) {
    assert.ok(view.title, `${view.view} has a title`);
    const hint = viewHint(view.title!);
    assert.ok(!hint.includes("\n") && hint.length < 220, hint);
    assert.match(hint, new RegExp(`looking at this result as Ratel's ${view.title} view`));
    assert.doesNotMatch(hint, /Claude|ChatGPT|Desktop|where the client/i);
  }
});

test("where show is listed, the instructions name it and a reader show draws points to it", async () => {
  const reader = stubbed(registry.get("get_agent_health") as McpOperation);
  const show = { ...stubbed(registry.get("show") as McpOperation), viewsOnly: true };
  const small = buildRegistry([reader, show]);
  const withShow = buildMcpAppCatalog(
    [
      {
        view: "show",
        html: "<!doctype html><html><body>show</body></html>",
        bindings: [{ tool: "show" }],
      },
    ],
    new Set(["whoami", ...small.keys()]),
  );
  const ask = async (message: Record<string, unknown>, clientRendersViews = true) => {
    const server = createRatelMcpServer({
      auth,
      registry: small,
      describeCaller: async () => ({ projectId: PROJECT }),
      contentOptIn: async () => true,
      apps: withShow,
      clientRendersViews,
    });
    const transport = new SingleMessageTransport();
    await server.connect(transport);
    const [response] = (await transport.handle({
      jsonrpc: "2.0",
      id: 1,
      ...message,
    } as JSONRPCMessage)) as unknown as Array<{
      result: { instructions?: string; content?: Array<{ text: string }> };
    }>;
    await server.close();
    return response.result;
  };
  const initialize = {
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    },
  };
  assert.ok((await ask(initialize)).instructions?.includes(SHOW_INSTRUCTIONS));
  assert.ok(!(await ask(initialize, false)).instructions?.includes(SHOW_INSTRUCTIONS));

  const health = await ask({
    method: "tools/call",
    params: { name: "get_agent_health", arguments: {} },
  });
  assert.equal(health.content?.at(-1)?.text, showHint("a health block"));
  const plain = await ask(
    { method: "tools/call", params: { name: "get_agent_health", arguments: {} } },
    false,
  );
  assert.equal(plain.content?.length, 1, "a client without views gets no hint");
});

test("a pinned card: show and update_pinned_card in its chat change it, its panel reads it, and no other chat or caller reaches it", async () => {
  const reader = stubbed(registry.get("get_agent_health") as McpOperation);
  const show = { ...stubbed(registry.get("show") as McpOperation), viewsOnly: true };
  const small = buildRegistry([reader, show]);
  const withShow = buildMcpAppCatalog(
    [
      {
        view: "show",
        html: "<!doctype html><html><body>show</body></html>",
        bindings: [{ tool: "show" }],
      },
    ],
    new Set(["whoami", ...small.keys()]),
  );
  const client = await createMigratedPGlite();
  await client.exec(
    `insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
     insert into projects (id, organization_id, name, slug) values
       ('${PROJECT}', '${ORG}', 'P', 'p'), ('${OTHER_PROJECT}', '${ORG}', 'Q', 'q');`,
  );
  let now = Date.parse("2026-12-18T10:00:00Z");
  const cards = showCardsIn(drizzle(client) as unknown as ShowCardsDb, () => now);
  type Answer = {
    result?: {
      isError?: boolean;
      content?: Array<{ text: string }>;
      structuredContent?: { data?: { changed?: boolean; pinned?: boolean; chat?: string } };
      tools?: Array<{
        name: string;
        _meta?: { ui?: unknown };
        annotations?: { readOnlyHint?: boolean };
      }>;
      _meta?: Record<
        string,
        { pinnedTo?: boolean; projectId?: string; stage?: { id: string; version: number } }
      >;
    };
  };
  const outcomes: string[] = [];
  let readContent = true;
  const ask = async (message: Record<string, unknown>, caller: McpAuthContext = auth) => {
    const server = createRatelMcpServer({
      auth: caller,
      registry: small,
      describeCaller: async () => ({ projectId: PROJECT }),
      projectOwner: async () => ({ organizationId: ORG }),
      contentOptIn: async () => readContent,
      onOutcome: ({ operationId, code }) => outcomes.push(`${operationId} ${code}`),
      apps: withShow,
      clientRendersViews: true,
      cards,
    });
    const transport = new SingleMessageTransport();
    await server.connect(transport);
    const [response] = (await transport.handle({
      jsonrpc: "2.0",
      id: 1,
      ...message,
    } as JSONRPCMessage)) as unknown as Answer[];
    await server.close();
    return response.result ?? {};
  };
  const call = (name: string, args: Record<string, unknown>, caller?: McpAuthContext) =>
    ask({ method: "tools/call", params: { name, arguments: args } }, caller);
  const health = { title: "Health", blocks: [{ kind: "health" }] };
  const someoneElse: McpAuthContext = { ...auth, projectId: OTHER_PROJECT, apiKeyId: "key-2" };

  const initialized = (await ask({
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    },
  })) as { instructions?: string };
  assert.ok(initialized.instructions?.includes(PIN_INSTRUCTIONS));

  const listed = (await ask({ method: "tools/list" })).tools ?? [];
  const update = listed.find((tool) => tool.name === "update_pinned_card");
  assert.ok(update, "listed next to show");
  assert.equal(update._meta?.ui, undefined, "bound to no view, so the host draws nothing");
  for (const tool of listed.filter(({ name }) => name === "show" || name === "update_pinned_card"))
    assert.notEqual(tool.annotations?.readOnlyHint, true, `${tool.name} writes a card`);

  // The first show of a chat names its chat token; the later calls of that chat pass it.
  const drawn = await call("show", health);
  const chat = drawn.structuredContent?.data?.chat ?? "";
  assert.match(chat, /^c_[0-9a-f]{8}$/);
  assert.ok(drawn.content?.[0]?.text.includes(`chat: "${chat}"`), "the model reads its token");
  const blocks = { ...health, chat };
  const unpinned = await call("update_pinned_card", blocks);
  assert.equal(unpinned.isError, true);
  assert.match(unpinned.content?.[0]?.text ?? "", /call show/i);
  // Each call of the model is one outcome, as every other tool's; the reads inside it are none.
  assert.deepEqual(outcomes, ["show ok", "update_pinned_card not_found"]);

  // A card in the chat is not pinned: the next show draws a new one, in the same chat.
  const id = drawn._meta?.[VIEW_META_KEY]?.stage?.id ?? "";
  assert.ok(id);
  await call("stage_get", { stageId: id, since: 1, shownAs: "inline" });
  const second = await call("show", blocks);
  assert.notEqual(second._meta?.[VIEW_META_KEY]?.stage?.id, id);
  assert.equal(second.structuredContent?.data?.chat, chat, "the token stays the chat's");

  // Its panel reports it pinned: show and update_pinned_card change it, and the panel reads it.
  const read = await call("stage_get", { stageId: id, since: 1, shownAs: "fullscreen" });
  assert.equal(read.structuredContent?.data?.changed, false);
  const toPanel = await call("show", blocks);
  assert.equal(toPanel._meta?.[VIEW_META_KEY]?.stage?.id, id);
  assert.equal(toPanel._meta?.[VIEW_META_KEY]?.pinnedTo, true);
  assert.match(toPanel.content?.[0]?.text ?? "", /side panel/);
  const changed = await call("update_pinned_card", blocks);
  assert.notEqual(changed.isError, true);
  const latest = await call("stage_get", { stageId: id, since: 2, shownAs: "fullscreen" });
  assert.equal(latest.structuredContent?.data?.changed, true);
  assert.equal(latest._meta?.[VIEW_META_KEY]?.stage?.version, 3);

  // Another chat of the same person, or a call without the token, draws its own card.
  const elsewhere = await call("show", health);
  assert.notEqual(elsewhere._meta?.[VIEW_META_KEY]?.stage?.id, id);
  assert.notEqual(elsewhere.structuredContent?.data?.chat, chat);
  const otherChat = { ...health, chat: elsewhere.structuredContent?.data?.chat };
  assert.notEqual((await call("show", otherChat))._meta?.[VIEW_META_KEY]?.pinnedTo, true);
  assert.equal((await call("update_pinned_card", otherChat)).isError, true);

  // Another caller neither reads this card nor writes to it.
  const foreign = await call("stage_get", { stageId: id, shownAs: "fullscreen" }, someoneElse);
  assert.equal(foreign.isError, true);
  assert.equal((await call("update_pinned_card", blocks, someoneElse)).isError, true);

  // A card keeps what its blocks read: a key with no content access does not reach it.
  const noContent: McpAuthContext = { ...auth, scopes: ["mcp:read", "mcp:write"] };
  assert.equal((await call("stage_get", { stageId: id }, noContent)).isError, true);
  readContent = false;
  assert.equal((await call("stage_get", { stageId: id })).isError, true);
  readContent = true;

  // A panel that stopped reading no longer counts as pinned; back in the chat, at once.
  now += SHOW_CARD_PINNED_MS + 1;
  assert.equal((await call("update_pinned_card", blocks)).isError, true);
  await call("stage_get", { stageId: id, since: 3, shownAs: "fullscreen" });
  assert.notEqual((await call("update_pinned_card", blocks)).isError, true);
  await call("stage_get", { stageId: id, since: 4, shownAs: "inline" });
  assert.equal((await call("update_pinned_card", blocks)).isError, true);

  // A person's pinned card follows the project of the answer that changed it, and is theirs only
  // while they reach its project.
  const member = {
    organizationId: ORG,
    role: "member",
    organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
  };
  const person: McpAuthContext = {
    kind: "oauth",
    externalUserId: "ext-1",
    userId: "user-1",
    memberships: [member],
  };
  const theirs = await call("show", { ...health, projectId: PROJECT }, person);
  const theirId = theirs._meta?.[VIEW_META_KEY]?.stage?.id ?? "";
  const theirChat = { ...health, chat: theirs.structuredContent?.data?.chat };
  await call("stage_get", { stageId: theirId, since: 1, shownAs: "fullscreen" }, person);
  const moved = await call("show", { ...theirChat, projectId: OTHER_PROJECT }, person);
  assert.equal(moved._meta?.[VIEW_META_KEY]?.pinnedTo, true);
  const panel = await call("stage_get", { stageId: theirId, since: 1 }, person);
  assert.equal(panel._meta?.[VIEW_META_KEY]?.projectId, OTHER_PROJECT);
  const removed: McpAuthContext = { ...person, memberships: [] };
  assert.equal((await call("stage_get", { stageId: theirId }, removed)).isError, true);

  // A day after its last change a card is gone: no read reaches it, and the next show of anyone
  // deletes it.
  now += 24 * 60 * 60 * 1000 + 1;
  assert.equal((await call("stage_get", { stageId: id })).isError, true);
  await call("show", health, someoneElse);
  const left = await client.query<{ owner: string }>("select owner from mcp_show_cards");
  assert.deepEqual(
    left.rows.map(({ owner }) => owner),
    [`project:${OTHER_PROJECT}`],
  );
});
