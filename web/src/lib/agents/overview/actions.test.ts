import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card } from "@/lib/agents/cards/types";
import type { PostMessageInput } from "@/lib/agents/threads/store";
import {
  createMemoryApprovalStore,
  createMemoryThreadStore,
} from "@/lib/agents/threads/test-support";
import { askOverview, type OverviewActionDeps } from "./actions";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const SHARED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const THEIRS = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DONE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const cardOf = (id: string, over: Partial<Card> = {}) =>
  ({ id, projectId: PROJECT, status: "open", privateTo: null, ...over }) as Card;
const CARDS = new Map([
  [SHARED, cardOf(SHARED)],
  [THEIRS, cardOf(THEIRS, { privateTo: "user_2" })],
  [DONE, cardOf(DONE, { status: "resolved" })],
]);

function deps(overrides: Partial<OverviewActionDeps> = {}) {
  const memory = createMemoryThreadStore();
  const posted: PostMessageInput[] = [];
  const scheduled: string[] = [];
  const value: OverviewActionDeps = {
    getSession: async () => ({ user: { id: "u1", externalId: "user_1", name: "Ada" } }),
    findProjectScope: async (projectId) =>
      projectId === PROJECT ? { project: { id: PROJECT }, organization: { id: ORG } } : null,
    enabled: async () => true,
    isRestricted: async () => false,
    store: {
      ...memory.store,
      postMessage: async (input) => {
        posted.push(input);
        return memory.store.postMessage(input);
      },
    },
    approvals: createMemoryApprovalStore(),
    cards: {
      getCard: async (projectId, id) => (projectId === PROJECT ? (CARDS.get(id) ?? null) : null),
    },
    scheduleRun: (projectId) => scheduled.push(projectId),
    ...overrides,
  };
  return { deps: value, posted, scheduled, memory };
}

test("the box: a private background ask that knows the cards in view", async () => {
  const { deps: d, posted, scheduled, memory } = deps();
  const asked = await askOverview(
    { projectId: PROJECT, text: "Group these by tool", cardIds: [SHARED, THEIRS, "nope"] },
    d,
  );
  assert.ok(asked.ok, JSON.stringify(asked));
  assert.deepEqual(scheduled, [PROJECT]);
  assert.equal(posted[0]?.privateTo, "user_1");
  assert.equal(posted[0]?.answerAsCard, true);
  assert.deepEqual(posted[0]?.overview, { cards: [SHARED] }, "only the cards the member may see");
  assert.equal((await memory.store.getThread(asked.threadId))?.privateTo, "user_1");
});

test("an edit of a card: its run replaces that card", async () => {
  const { deps: d, posted } = deps();
  const asked = await askOverview(
    { projectId: PROJECT, text: "Make it 5%", replace: SHARED, cardIds: [] },
    d,
  );
  assert.ok(asked.ok);
  assert.deepEqual(posted[0]?.overview, { cards: [SHARED], replace: SHARED });
});

test("an edit of a card the member cannot see, or that is no longer open, is refused", async () => {
  const { deps: d, posted } = deps();
  for (const replace of [THEIRS, DONE, "dddddddd-dddd-4ddd-8ddd-dddddddddddd"]) {
    const asked = await askOverview({ projectId: PROJECT, text: "Change it", replace }, d);
    assert.equal(asked.ok, false, replace);
  }
  assert.equal(posted.length, 0);
});

test("with the switch off, or no text, nothing is asked", async () => {
  const off = deps({ enabled: async () => false });
  const refused = await askOverview({ projectId: PROJECT, text: "hi" }, off.deps);
  assert.deepEqual(refused, { ok: false, error: "The agent is not on." });
  const empty = deps();
  assert.equal((await askOverview({ projectId: PROJECT, text: "  " }, empty.deps)).ok, false);
  assert.equal(off.posted.length + empty.posted.length, 0);
});
