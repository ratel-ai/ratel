import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryThreadStore } from "@/lib/agents/threads/test-support";
import { finishPageCommand, listPageCommands, type PageCommandDeps } from "./actions";
import { createMemoryUiCommandStore } from "./test-support";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const ORG = "22222222-2222-4222-8222-222222222222";

async function setup(actor = "user_ana", mode: "interactive" | "chat" = "interactive") {
  const threads = createMemoryThreadStore();
  const commands = createMemoryUiCommandStore();
  const posted = await threads.store.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    authorId: "user_ana",
    text: "Show me last week.",
    privateTo: "user_ana",
    mode,
  });
  const command = await commands.create({
    kind: "focus_element",
    target: "filters",
    params: {},
    threadId: posted.threadId,
    projectId: PROJECT,
    runJobId: posted.runJobId ?? "",
  });
  const deps: PageCommandDeps = {
    getSession: async () => ({ user: { id: actor, externalId: actor, name: actor } }),
    findProjectScope: async () => ({ project: { id: PROJECT }, organization: { id: ORG } }),
    enabled: async () => true,
    isRestricted: async () => false,
    threads: threads.store,
    commands,
  };
  return { deps, commands, command, threadId: posted.threadId };
}

test("the member's page takes the pending commands and writes the result with the page", async () => {
  const { deps, commands, command, threadId } = await setup();
  const listed = await listPageCommands({ projectId: PROJECT, threadId }, deps);
  assert.ok(listed.ok);
  assert.deepEqual(listed.commands, [
    { id: command.id, kind: "focus_element", target: "filters", params: {} },
  ]);
  const page = {
    projectId: PROJECT,
    page: { id: "explore", title: "Explore", path: `/project/${PROJECT}/explore` },
  };
  const done = await finishPageCommand(
    { projectId: PROJECT, threadId, commandId: command.id, ok: true, note: "Focused.", page },
    deps,
  );
  assert.deepEqual(done, { ok: true });
  assert.deepEqual(commands.rows[0]?.result, { note: "Focused.", page });
  const again = await finishPageCommand(
    { projectId: PROJECT, threadId, commandId: command.id, ok: false, error: "late" },
    deps,
  );
  assert.equal(again.ok, false);
});

test("a page of another project is not kept with the result", async () => {
  const { deps, commands, command, threadId } = await setup();
  await finishPageCommand(
    {
      projectId: PROJECT,
      threadId,
      commandId: command.id,
      ok: true,
      page: {
        projectId: OTHER,
        page: { id: "explore", title: "Explore", path: `/project/${OTHER}/explore` },
      },
    },
    deps,
  );
  assert.deepEqual(commands.rows[0]?.result, {});
});

test("another member, or a chat thread, has no page commands", async () => {
  const ben = await setup("user_ben");
  assert.deepEqual(
    await listPageCommands({ projectId: PROJECT, threadId: ben.threadId }, ben.deps),
    {
      ok: false,
      error: "This thread does not exist.",
    },
  );
  const chat = await setup("user_ana", "chat");
  const listed = await listPageCommands({ projectId: PROJECT, threadId: chat.threadId }, chat.deps);
  assert.equal(listed.ok, false);
});
