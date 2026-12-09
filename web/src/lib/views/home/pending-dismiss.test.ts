import assert from "node:assert/strict";
import { test } from "node:test";
import { createDismissQueue, type DismissSnapshot, type DismissStore } from "./pending-dismiss";

type Sent = { ok: true } | { ok: false; error: string };

function harness(
  answer: (item: string) => Promise<Sent> = async () => ({ ok: true }),
  left: Record<string, string> = {},
) {
  const sent: string[] = [];
  const changes: DismissSnapshot[] = [];
  // What the tab keeps across a reload.
  const kept = { items: left };
  const store: DismissStore<string> = {
    load: () => kept.items,
    save: (items) => {
      kept.items = items;
    },
  };
  const started: string[] = [];
  const queue = createDismissQueue<string>({
    send: (item) => {
      sent.push(item);
      return answer(item);
    },
    onChange: (snapshot) => changes.push(snapshot),
    onSend: (id) => started.push(id),
    store,
  });
  return { queue, sent, changes, kept, started };
}

test("a dismissed card is hidden at once and nothing is sent yet", () => {
  const { queue, sent, changes } = harness();
  queue.add("card-1", "skip card-1");
  assert.deepEqual(queue.snapshot().hidden, ["card-1"]);
  assert.deepEqual(sent, []);
  assert.deepEqual(changes.at(-1)?.hidden, ["card-1"]);
});

test("Undo shows the card again and its action is never sent", async () => {
  const { queue, sent } = harness();
  queue.add("card-1", "skip card-1");
  queue.undo("card-1");
  assert.deepEqual(queue.snapshot().hidden, []);
  await queue.commit("card-1");
  queue.flush();
  assert.deepEqual(sent, []);
});

test("a commit sends the action once and the card stays hidden", async () => {
  const { queue, sent } = harness();
  queue.add("card-1", "reject card-1");
  await queue.commit("card-1");
  await queue.commit("card-1");
  assert.deepEqual(sent, ["reject card-1"]);
  // A poll that still lists the card must not bring it back.
  assert.deepEqual(queue.snapshot().hidden, ["card-1"]);
});

test("the card stays hidden while its action is in flight", async () => {
  let release: (sent: Sent) => void = () => {};
  const { queue } = harness(() => new Promise<Sent>((resolve) => (release = resolve)));
  queue.add("card-1", "skip card-1");
  const committed = queue.commit("card-1");
  assert.deepEqual(queue.snapshot().hidden, ["card-1"]);
  // Undo comes too late: the action is on its way.
  queue.undo("card-1");
  assert.deepEqual(queue.snapshot().hidden, ["card-1"]);
  release({ ok: true });
  await committed;
  assert.deepEqual(queue.snapshot().hidden, ["card-1"]);
});

test("a refused action shows the card again with its error", async () => {
  const { queue, changes } = harness(async () => ({
    ok: false,
    error: "Already resolved by Ada.",
  }));
  queue.add("card-1", "reject card-1");
  await queue.commit("card-1");
  assert.deepEqual(queue.snapshot(), {
    hidden: [],
    errors: { "card-1": "Already resolved by Ada." },
  });
  assert.deepEqual(changes.at(-1), queue.snapshot());
});

test("an action that throws shows the card again with a plain error", async () => {
  const { queue } = harness(async () => {
    throw new Error("network");
  });
  queue.add("card-1", "skip card-1");
  await queue.commit("card-1");
  assert.deepEqual(queue.snapshot().hidden, []);
  assert.equal(queue.snapshot().errors["card-1"], "Could not dismiss the card. Try again.");
});

test("dismissing again or clearing drops the card's error", async () => {
  const { queue } = harness(async () => ({ ok: false, error: "No." }));
  queue.add("card-1", "skip card-1");
  await queue.commit("card-1");
  queue.clearError("card-1");
  assert.deepEqual(queue.snapshot().errors, {});
  queue.add("card-1", "skip card-1");
  await queue.commit("card-1");
  queue.add("card-1", "skip card-1");
  assert.deepEqual(queue.snapshot(), { hidden: ["card-1"], errors: {} });
});

test("flush sends every waiting action, and only those", async () => {
  const { queue, sent } = harness();
  queue.add("card-1", "skip card-1");
  queue.add("card-2", "reject card-2");
  queue.add("card-3", "skip card-3");
  queue.undo("card-2");
  await queue.commit("card-1");
  queue.flush();
  queue.flush();
  assert.deepEqual(sent, ["skip card-1", "skip card-3"]);
});

test("an action is kept for the next page until it is undone or answered", async () => {
  let release: (sent: Sent) => void = () => {};
  const { queue, kept } = harness(() => new Promise<Sent>((resolve) => (release = resolve)));
  queue.add("card-1", "skip card-1");
  queue.add("card-2", "reject card-2");
  assert.deepEqual(kept.items, { "card-1": "skip card-1", "card-2": "reject card-2" });
  queue.undo("card-2");
  assert.deepEqual(kept.items, { "card-1": "skip card-1" });
  // In flight: a page that goes away now may never get the answer.
  const committed = queue.commit("card-1");
  assert.deepEqual(kept.items, { "card-1": "skip card-1" });
  release({ ok: true });
  await committed;
  assert.deepEqual(kept.items, {});
});

test("a refused action is not kept for the next page", async () => {
  const { queue, kept } = harness(async () => ({ ok: false, error: "No." }));
  queue.add("card-1", "skip card-1");
  await queue.commit("card-1");
  assert.deepEqual(kept.items, {});
});

test("resume sends what the page before left behind, with those cards hidden", async () => {
  const { queue, sent, kept } = harness(async () => ({ ok: true }), { "card-9": "skip card-9" });
  assert.deepEqual(queue.snapshot().hidden, []);
  const resumed = queue.resume();
  assert.deepEqual(queue.snapshot().hidden, ["card-9"]);
  // A second resume (a remount) sends nothing twice.
  await Promise.all([resumed, queue.resume()]);
  assert.deepEqual(sent, ["skip card-9"]);
  assert.deepEqual(kept.items, {});
  assert.deepEqual(queue.snapshot().hidden, ["card-9"]);
});

test("without a store nothing is kept and resume does nothing", async () => {
  const sent: string[] = [];
  const queue = createDismissQueue<string>({
    send: async (item) => {
      sent.push(item);
      return { ok: true };
    },
    onChange: () => {},
  });
  await queue.resume();
  queue.add("card-1", "skip card-1");
  await queue.commit("card-1");
  assert.deepEqual(sent, ["skip card-1"]);
});

test("a send that dies while the page goes away is kept for the next page", async () => {
  const { queue, kept } = harness(async () => {
    throw new Error("Failed to fetch");
  });
  queue.add("card-1", "skip card-1");
  queue.flush();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(kept.items, { "card-1": "skip card-1" });
});

test("after a resume the page is here again: a failed send shows the card with its error", async () => {
  const { queue, kept } = harness(async () => {
    throw new Error("network");
  });
  // A surface that mounts, unmounts and mounts again (React's strict mode).
  queue.flush();
  await queue.resume();
  queue.add("card-1", "skip card-1");
  await queue.commit("card-1");
  assert.deepEqual(queue.snapshot().hidden, []);
  assert.deepEqual(kept.items, {});
});

test("a send that starts tells the surface, so it can close the card's Undo toast", async () => {
  const { queue, started } = harness();
  queue.add("card-1", "skip card-1");
  queue.add("card-2", "skip card-2");
  queue.undo("card-2");
  assert.deepEqual(started, []);
  queue.flush();
  await queue.commit("card-1");
  assert.deepEqual(started, ["card-1"]);
});

test("resume does not send again a dismiss that arrived: its card is not open any more", async () => {
  const { queue, sent, kept } = harness(async () => ({ ok: true }), {
    "card-1": "skip card-1",
    "card-2": "skip card-2",
  });
  await queue.resume(async (item) => item === "skip card-2");
  assert.deepEqual(sent, ["skip card-2"]);
  assert.deepEqual(kept.items, {});
  assert.deepEqual([...queue.snapshot().hidden].sort(), ["card-1", "card-2"]);
  assert.deepEqual(queue.snapshot().errors, {});
});

test("resume sends a dismiss when it cannot know that it arrived", async () => {
  const { queue, sent } = harness(async () => ({ ok: true }), { "card-1": "skip card-1" });
  await queue.resume(async () => {
    throw new Error("no list");
  });
  assert.deepEqual(sent, ["skip card-1"]);
});

test("a refusal of a dismiss that resume sent again is an answer: no error, nothing kept", async () => {
  const { queue, kept } = harness(async () => ({ ok: false, error: "Already resolved by Ada." }), {
    "card-1": "reject card-1",
  });
  await queue.resume();
  assert.deepEqual(kept.items, {});
  // The list decides whether the card still shows.
  assert.deepEqual(queue.snapshot(), { hidden: [], errors: {} });
});

test("a page that comes back sends what died while it went away", async () => {
  let online = false;
  const { queue, sent, kept } = harness(async () => {
    if (!online) throw new Error("Failed to fetch");
    return { ok: true };
  });
  queue.add("card-1", "skip card-1");
  queue.flush();
  await new Promise((resolve) => setImmediate(resolve));
  online = true;
  // The back/forward cache restored the page: the same queue, the card still open.
  await queue.resume(async () => true);
  assert.deepEqual(sent, ["skip card-1", "skip card-1"]);
  assert.deepEqual(kept.items, {});
  assert.deepEqual(queue.snapshot(), { hidden: ["card-1"], errors: {} });
});
