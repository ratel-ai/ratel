import assert from "node:assert/strict";
import { test } from "node:test";
import {
  answeredNow,
  askStatus,
  CLOSED,
  IDLE_LINES,
  isNewChatKey,
  isToggleKey,
  ownsShortcut,
  pillMore,
  pillPhase,
  pillText,
  type WidgetState,
  widgetReducer,
} from "./machine";

const at = (view: WidgetState["view"], over: Partial<WidgetState> = {}): WidgetState => ({
  ...CLOSED,
  view,
  ...over,
});

test("Cmd+E opens and closes, nothing else: the cards with the box under them when cards wait", () => {
  const open = widgetReducer(CLOSED, { type: "toggle", cards: 2 });
  assert.equal(open.view, "cards");
  assert.equal(widgetReducer(open, { type: "toggle", cards: 2 }).view, "closed");
  for (const view of ["cards", "composer", "chat"] as const) {
    assert.equal(widgetReducer(at(view), { type: "toggle", cards: 2 }).view, "closed", view);
  }
});

test("the first Cmd+E with no card opens the composer", () => {
  assert.equal(widgetReducer(CLOSED, { type: "toggle", cards: 0 }).view, "composer");
});

test("Escape closes any open view", () => {
  for (const view of ["cards", "composer", "chat"] as const) {
    assert.equal(widgetReducer(at(view), { type: "escape" }).view, "closed");
  }
});

test("Enter sends in the background: the composer closes and the question works", () => {
  const sent = widgetReducer(at("composer"), {
    type: "sent",
    how: "background",
    threadId: "t1",
    question: "Which alert is noisy?",
  });
  assert.equal(sent.view, "closed");
  assert.deepEqual(sent.asks, [
    { threadId: "t1", question: "Which alert is noisy?", status: null },
  ]);
  assert.equal(pillPhase(sent, 0), "working");
});

test("Enter works here: the small chat opens at once on the new session, so the work is in view", () => {
  const sent = widgetReducer(at("composer"), {
    type: "sent",
    how: "interactive",
    threadId: "t1",
    question: "What am I looking at?",
  });
  assert.equal(sent.view, "chat");
  assert.deepEqual(sent.asks, []);
  assert.deepEqual(sent.session, {
    threadId: "t1",
    question: "What am I looking at?",
    working: true,
  });
  assert.equal(pillPhase(sent, 0), "working");
});

test("a click on the pill of a session opens the small chat; Escape closes it, the work goes on", () => {
  const working = at("closed", {
    session: { threadId: "t1", question: "q", working: true },
    asks: [{ threadId: "t2", question: "bg", status: null }],
  });
  const chat = widgetReducer(working, { type: "click", cards: 2 });
  assert.equal(chat.view, "chat");
  const closed = widgetReducer(chat, { type: "escape" });
  assert.equal(closed.view, "closed");
  assert.equal(closed.session?.working, true);
  assert.equal(widgetReducer(chat, { type: "click", cards: 2 }).view, "closed");
});

test("New in the small chat leaves the session for the box, and Cmd+E opens the box from then on", () => {
  const chat = at("chat", { session: { threadId: "t1", question: "q", working: true } });
  const fresh = widgetReducer(chat, { type: "new", cards: 2 });
  assert.equal(fresh.view, "cards");
  assert.equal(fresh.session, null);
  const closed = widgetReducer(fresh, { type: "escape" });
  assert.equal(widgetReducer(closed, { type: "toggle", cards: 0 }).view, "composer");
});

test("a follow-up in the small chat keeps it open and works again in the same thread", () => {
  const chat = at("chat", { session: { threadId: "t1", question: "q", working: false } });
  const sent = widgetReducer(chat, {
    type: "sent",
    how: "interactive",
    threadId: "t1",
    question: "And yesterday?",
  });
  assert.equal(sent.view, "chat");
  assert.deepEqual(sent.session, { threadId: "t1", question: "q", working: true });
});

test("the session's end leaves the chat to open; a new Cmd+Enter starts a new session", () => {
  const working = at("closed", { session: { threadId: "t1", question: "q", working: true } });
  const done = widgetReducer(working, { type: "session", threadId: "t1", working: false });
  assert.deepEqual(done.session, { threadId: "t1", question: "q", working: false });
  assert.equal(pillPhase(done, 0), "idle");
  assert.equal(widgetReducer(done, { type: "click", cards: 0 }).view, "chat");
  assert.equal(
    widgetReducer(done, { type: "session", threadId: "other", working: true }),
    done,
    "another thread's news changes nothing",
  );
  const next = widgetReducer(done, {
    type: "sent",
    how: "interactive",
    threadId: "t2",
    question: "new",
  });
  assert.equal(next.session?.threadId, "t2");
});

test("a click and Cmd+E are one gesture: open where the member was, then close", () => {
  const session = { threadId: "t1", question: "q", working: true };
  const asks = [{ threadId: "t2", question: "Q", status: "Reading" }];
  for (const type of ["click", "toggle"] as const) {
    const withSession = widgetReducer(at("closed", { session, asks }), { type, cards: 1 });
    assert.equal(withSession.view, "chat", type);
    assert.equal(widgetReducer(withSession, { type, cards: 1 }).view, "closed", type);
    // Background work shows on the pill: opening goes to the box, not to a list of it.
    const working = widgetReducer(at("closed", { asks }), { type, cards: 0 });
    assert.equal(working.view, "composer", type);
    assert.equal(pillPhase(working, 0), "working");
  }
});

test("a click on the idle pill opens what Cmd+E opens", () => {
  assert.equal(widgetReducer(CLOSED, { type: "click", cards: 1 }).view, "cards");
  assert.equal(widgetReducer(CLOSED, { type: "click", cards: 0 }).view, "composer");
});

test("a finished ask brings its private card forward on the open stack", () => {
  const working = at("composer", {
    asks: [
      { threadId: "t1", question: "Q1", status: null },
      { threadId: "t2", question: "Q2", status: null },
    ],
  });
  const done = widgetReducer(working, { type: "finished", threadId: "t1", cardId: "c9" });
  assert.equal(done.view, "cards");
  assert.equal(done.arrived, "c9");
  assert.deepEqual(
    done.asks.map((ask) => ask.threadId),
    ["t2"],
  );
  assert.equal(pillPhase(done, 1), "working", "one more question still runs");
});

test("a status update changes only its ask", () => {
  const working = at("closed", { asks: [{ threadId: "t1", question: "Q", status: null }] });
  const next = widgetReducer(working, {
    type: "status",
    threadId: "t1",
    status: "Running list_traces",
  });
  assert.equal(next.asks[0]?.status, "Running list_traces");
  assert.equal(widgetReducer(next, { type: "status", threadId: "zz", status: "x" }), next);
});

test("the pill: idle, with cards it marks them, working wins", () => {
  assert.equal(pillPhase(CLOSED, 0), "idle");
  assert.equal(pillPhase(CLOSED, 3), "cards");
});

test("Cmd+E on macOS and Ctrl+E elsewhere is the toggle; other keys are not", () => {
  const key = (over: Partial<KeyboardEventInit & { key: string }>) => ({
    key: "e",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...over,
  });
  assert.equal(isToggleKey(key({ metaKey: true }), true), true);
  assert.equal(isToggleKey(key({ ctrlKey: true }), true), false);
  assert.equal(isToggleKey(key({ ctrlKey: true }), false), true);
  assert.equal(isToggleKey(key({ metaKey: true, key: "E" }), true), true);
  assert.equal(isToggleKey(key({ metaKey: true, shiftKey: true }), true), false);
  assert.equal(isToggleKey(key({ metaKey: true, key: "k" }), true), false);
  // Browser autofill sends a keydown with no key.
  assert.equal(isToggleKey(key({ key: undefined }), true), false);
});

test("Cmd+Shift+O on macOS and Ctrl+Shift+O elsewhere is New; Cmd+O and others are not", () => {
  const key = (over: Partial<KeyboardEventInit & { key: string }>) => ({
    key: "O",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: true,
    ...over,
  });
  assert.equal(isNewChatKey(key({ metaKey: true }), true), true);
  assert.equal(isNewChatKey(key({ metaKey: true, key: "o" }), true), true);
  assert.equal(isNewChatKey(key({ ctrlKey: true }), true), false);
  assert.equal(isNewChatKey(key({ ctrlKey: true }), false), true);
  assert.equal(isNewChatKey(key({ metaKey: true, shiftKey: false }), true), false);
  assert.equal(isNewChatKey(key({ metaKey: true, altKey: true }), true), false);
  assert.equal(isNewChatKey(key({ metaKey: true, key: "N" }), true), false);
  assert.equal(isNewChatKey(key({ key: undefined }), true), false);
});

test("the shortcut stays with a page's text field, but not with the widget's own composer", () => {
  const field = { tagName: "TEXTAREA", isContentEditable: false, inWidget: false };
  assert.equal(ownsShortcut(field), false);
  assert.equal(ownsShortcut({ ...field, inWidget: true }), true);
  assert.equal(
    ownsShortcut({ tagName: "INPUT", isContentEditable: false, inWidget: false }),
    false,
  );
  assert.equal(ownsShortcut({ tagName: "DIV", isContentEditable: true, inWidget: false }), false);
  assert.equal(
    ownsShortcut({ tagName: "BUTTON", isContentEditable: false, inWidget: false }),
    true,
  );
  assert.equal(ownsShortcut(null), true);
});

test("a run's status is its latest step: a tool call, the start of its text, or thinking", () => {
  const agent = (parts: unknown[]) => ({ author: "agent", parts });
  assert.equal(askStatus([]), "Thinking…");
  assert.equal(
    askStatus([
      { author: "human", parts: [{ type: "text", text: "Q" }] },
      agent([{ type: "tool", name: "list_traces", status: "ok" }]),
    ]),
    "Listing traces · step 1",
  );
  assert.equal(
    askStatus([
      agent([{ type: "text", text: "The checkout alert fires on every deploy. It is noisy." }]),
    ]),
    "The checkout alert fires on every deploy.",
  );
  assert.equal(
    askStatus([
      agent([
        { type: "ack", messageId: "m", decision: "queue" },
        { type: "text", text: "Seen." },
      ]),
    ]),
    "Thinking…",
  );
});

test("on the Overview, a finished ask brings its card forward in the panel and opens nothing", () => {
  const working = at("closed", { asks: [{ threadId: "t1", question: "Q", status: null }] });
  const done = widgetReducer(working, {
    type: "finished",
    threadId: "t1",
    cardId: "c1",
    inPlace: true,
  });
  assert.equal(done.view, "closed");
  assert.equal(done.arrived, "c1");
});

test("resume with an open interactive thread sets the session, so a reload keeps it", () => {
  const session = { threadId: "t1", question: "Delete the noisy alert", working: true };
  const resumed = widgetReducer(CLOSED, { type: "resume", asks: [], session });
  assert.deepEqual(resumed.session, session);
  assert.equal(resumed.view, "closed");
  assert.equal(pillPhase(resumed, 0), "working");
  // The pill opens its small chat, as before the reload.
  assert.equal(widgetReducer(resumed, { type: "click", cards: 0 }).view, "chat");
});

test("resume with an approval that waits opens the small chat, where Approve and Deny are", () => {
  const session = { threadId: "t1", question: "Delete the noisy alert", working: true };
  const resumed = widgetReducer(CLOSED, { type: "resume", asks: [], session, awaiting: true });
  assert.equal(resumed.view, "chat");
  assert.deepEqual(resumed.session, session);
});

test("resume never replaces the session of this page, or a view the member opened", () => {
  const mine = { threadId: "t2", question: "Mine", working: true };
  const other = { threadId: "t1", question: "Older", working: true };
  const kept = widgetReducer(at("composer", { session: mine }), {
    type: "resume",
    asks: [],
    session: other,
    awaiting: true,
  });
  assert.deepEqual(kept.session, mine);
  assert.equal(kept.view, "composer");
  const typing = widgetReducer(at("composer"), {
    type: "resume",
    asks: [],
    session: other,
    awaiting: true,
  });
  assert.deepEqual(typing.session, other);
  assert.equal(typing.view, "composer", "an open composer is not closed under the member");
});

test("a reply to a card works in the background as an ask that names its card", () => {
  const sent = widgetReducer(at("cards"), {
    type: "sent",
    how: "background",
    threadId: "t7",
    cardId: "c7",
    question: "Only for the billing agent.",
  });
  assert.equal(sent.view, "closed");
  assert.deepEqual(sent.asks, [
    { threadId: "t7", cardIds: ["c7"], question: "Only for the billing agent.", status: null },
  ]);
  assert.equal(pillPhase(sent, 3), "working");
});

test("a second reply in a thread that still works keeps one ask, with both cards away", () => {
  const first = widgetReducer(at("cards"), {
    type: "sent",
    how: "background",
    threadId: "t7",
    cardId: "c7",
    question: "First.",
  });
  const second = widgetReducer(first, {
    type: "sent",
    how: "background",
    threadId: "t7",
    cardId: "c8",
    question: "Second.",
  });
  // The run works on both: neither card is back before it ends. The latest words show.
  assert.deepEqual(second.asks, [
    { threadId: "t7", cardIds: ["c7", "c8"], question: "Second.", status: null },
  ]);
  const again = widgetReducer(second, {
    type: "sent",
    how: "background",
    threadId: "t7",
    cardId: "c7",
    question: "Third.",
  });
  assert.deepEqual(again.asks[0]?.cardIds, ["c7", "c8"]);
});

test("work that ends with no card to show leaves the view as it is", () => {
  const working = at("closed", { asks: [{ threadId: "t1", question: "Q", status: null }] });
  const done = widgetReducer(working, { type: "finished", threadId: "t1", cardId: null });
  assert.equal(done.view, "closed");
  assert.equal(done.arrived, null);
  assert.deepEqual(done.asks, []);
  const open = widgetReducer(at("composer", { asks: working.asks }), {
    type: "finished",
    threadId: "t1",
    cardId: null,
  });
  assert.equal(open.view, "composer");
});

test("a step says what the agent does in words, and which step it is", () => {
  const agent = (parts: unknown[]) => ({ author: "agent", parts });
  const tools = (...names: string[]) =>
    askStatus([agent(names.map((name) => ({ type: "tool", name, status: "ok" })))]);
  assert.equal(tools("search_capabilities"), "Looking for tools · step 1");
  assert.equal(
    tools("search_capabilities", "get_trace_conversation"),
    "Reading trace conversation · step 2",
  );
  assert.equal(tools("a", "b", "query_monitoring"), "Querying monitoring · step 3");
  assert.equal(tools("change_my_overview"), "Changing my overview · step 1");
  assert.equal(tools("evals_get_run"), "Using evals get run · step 1");
});

test("a chat left with New while it works stays in sight as work, and opens again in the small chat", () => {
  const chat = at("chat", {
    session: { threadId: "t1", question: "Compact my widgets", working: true },
  });
  const fresh = widgetReducer(chat, { type: "new", cards: 0 });
  assert.equal(fresh.view, "composer");
  assert.equal(fresh.session, null);
  assert.deepEqual(fresh.asks, [
    { threadId: "t1", question: "Compact my widgets", status: null, here: true },
  ]);
  const back = widgetReducer(fresh, { type: "reopen", threadId: "t1" });
  assert.equal(back.view, "chat");
  assert.deepEqual(back.session, { threadId: "t1", question: "Compact my widgets", working: true });
  assert.deepEqual(back.asks, []);
  // A question asked in the background has no small chat: nothing opens.
  const asked = at("composer", { asks: [{ threadId: "t2", question: "Q", status: null }] });
  assert.equal(widgetReducer(asked, { type: "reopen", threadId: "t2" }), asked);
});

test("a question at work in the background opens in the small chat to look at, and stays background work", () => {
  const work = { threadId: "t2", question: "Which tool fails most?", status: "Listing tools" };
  const session = { threadId: "t1", question: "Compact my widgets", working: false };
  const box = at("composer", { asks: [work], session });
  const peeked = widgetReducer(box, { type: "peek", threadId: "t2" });
  assert.equal(peeked.view, "chat");
  assert.deepEqual(peeked.peek, { threadId: "t2", question: "Which tool fails most?" });
  // The work and the member's own session stay as they are.
  assert.deepEqual(peeked.asks, [work]);
  assert.deepEqual(peeked.session, session);
  // Unknown work: nothing opens.
  assert.equal(widgetReducer(box, { type: "peek", threadId: "t9" }), box);
  // Its run ends while it shows: the chat stays on it, with the card ready for later.
  const ended = widgetReducer(peeked, { type: "finished", threadId: "t2", cardId: "c1" });
  assert.equal(ended.view, "chat");
  assert.deepEqual(ended.peek, peeked.peek);
  assert.deepEqual(ended.asks, []);
  assert.equal(ended.arrived, "c1");
  // Escape, Cmd+E and New leave it; the next open is as before.
  assert.equal(widgetReducer(peeked, { type: "escape" }).peek, null);
  const closed = widgetReducer(peeked, { type: "toggle", cards: 0 });
  assert.equal(closed.view, "closed");
  assert.equal(closed.peek, null);
  const fresh = widgetReducer(peeked, { type: "new", cards: 2 });
  assert.equal(fresh.view, "cards");
  assert.equal(fresh.peek, null);
  assert.deepEqual(fresh.session, session);
  assert.deepEqual(fresh.asks, [work]);
  // A follow-up from its chat makes it the member's session, here.
  const done = widgetReducer(peeked, { type: "finished", threadId: "t2", cardId: null });
  const followed = widgetReducer(done, {
    type: "sent",
    how: "interactive",
    threadId: "t2",
    question: "And the second?",
  });
  assert.equal(followed.peek, null);
  assert.equal(followed.view, "chat");
  assert.deepEqual(followed.session, {
    threadId: "t2",
    question: "Which tool fails most?",
    working: true,
  });
});

test("a chat that was done when the member left it is not work", () => {
  const chat = at("chat", { session: { threadId: "t1", question: "q", working: false } });
  assert.deepEqual(widgetReducer(chat, { type: "new", cards: 0 }).asks, []);
});

test("a page load does not bring back as the session a chat the member left", () => {
  const left = at("composer", {
    asks: [{ threadId: "t1", question: "q", status: null, here: true }],
  });
  const resumed = widgetReducer(left, {
    type: "resume",
    asks: [],
    session: { threadId: "t1", question: "q", working: true },
  });
  assert.equal(resumed.session, null);
});

test("the step counts every step since the member's latest message, across the agent's messages", () => {
  const tool = (name: string) => ({ type: "tool", name, status: "ok" });
  assert.equal(
    askStatus([
      { author: "agent", parts: [tool("list_traces")] },
      { author: "human", parts: [{ type: "text", text: "And yesterday?" }] },
      { author: "agent", parts: [tool("search_capabilities"), tool("get_span_totals")] },
      { author: "agent", parts: [tool("get_run_stats")] },
    ]),
    "Reading run stats · step 3",
  );
});

test("a chat the member left that ends is the session again: its answer waits in the small chat", () => {
  const left = at("composer", {
    asks: [{ threadId: "t1", question: "q", status: "Thinking…", here: true }],
  });
  const done = widgetReducer(left, { type: "finished", threadId: "t1", cardId: null });
  assert.deepEqual(done.asks, []);
  assert.deepEqual(done.session, { threadId: "t1", question: "q", working: false });
  assert.equal(done.view, "composer", "the open box stays");
  assert.equal(
    widgetReducer({ ...done, view: "closed" }, { type: "toggle", cards: 0 }).view,
    "chat",
  );
});

test("the pill says the one thing that matters most now, in this order", () => {
  const idle = { approval: null, working: [], done: null, chat: false, cards: 0, idle: 0 };
  assert.equal(
    pillText({ ...idle, approval: "change_my_overview", working: ["Thinking…"], cards: 2 }),
    "Waiting for your OK · Change my overview",
  );
  assert.equal(pillText({ ...idle, approval: "" }), "Waiting for your OK");
  assert.equal(
    pillText({ ...idle, working: ["Listing alerts · step 2"], cards: 2 }),
    "Listing alerts · step 2",
  );
  assert.equal(pillText({ ...idle, working: [null] }), "Starting…");
  assert.equal(pillText({ ...idle, working: ["a", "b"] }), "2 at work");
  assert.equal(
    pillText({ ...idle, done: "your answer is in the chat", chat: true }),
    "Done · your answer is in the chat",
  );
  assert.equal(pillText({ ...idle, chat: true, cards: 1 }), "Back to the chat");
  const card = { title: "Add a fast error-rate alert", decide: true };
  assert.equal(pillText({ ...idle, cards: 3, card }), "Decide: Add a fast error-rate alert");
  assert.equal(pillMore({ ...idle, cards: 3, card }), 2, "the two others show as +2");
  assert.equal(pillMore({ ...idle, cards: 3, card, working: ["x"] }), 0);
  assert.equal(
    pillText({ ...idle, cards: 1, card: { title: "Weekly recap", decide: false } }),
    "Read: Weekly recap",
  );
  assert.equal(pillText({ ...idle, cards: 2 }), "2 cards wait");
  const setup = { title: "Connect GitHub", index: 1, total: 4, here: false };
  assert.equal(
    pillText({ ...idle, setup }),
    "Setup 1 of 4 · Connect GitHub",
    "not all is good yet",
  );
  assert.equal(pillText({ ...idle, setup: { ...setup, here: true } }), "Ask the agent");
  assert.equal(pillText({ ...idle, setup, cards: 2 }), "2 cards wait");
  // Idle, it says so, and takes turns between a few ways of saying it.
  assert.equal(pillText(idle), IDLE_LINES[0]);
  assert.equal(pillText({ ...idle, idle: 1 }), IDLE_LINES[1]);
  assert.equal(pillText({ ...idle, idle: IDLE_LINES.length }), IDLE_LINES[0]);
  assert.ok(IDLE_LINES.length >= 2);
  assert.ok(
    IDLE_LINES.every((line) => !/^(Open|Show|Take)\b/.test(line)),
    "no command",
  );
});

test("a pill that holds the pile counts its cards, and names none", () => {
  const idle = { approval: null, working: [], done: null, chat: false, cards: 0, idle: 0 };
  const card = { title: "Add a fast error-rate alert", decide: true };
  const pile = { ...idle, card, holdsPile: true };
  assert.equal(pillText({ ...pile, cards: 5 }), "5 cards for you");
  assert.equal(pillText({ ...pile, cards: 1 }), "1 card for you");
  assert.equal(pillMore({ ...pile, cards: 5 }), 0, "the words have the count");
  assert.equal(pillText({ ...pile, cards: 5, working: ["Listing alerts"] }), "Listing alerts");
  assert.equal(pillText({ ...pile, card: null }), IDLE_LINES[0]);
});

test("a finished chat left with New stays answered for a while, and opens again in the small chat", () => {
  const chat = at("chat", {
    session: { threadId: "t1", question: "Propose alerts", working: false },
  });
  const fresh = widgetReducer(chat, { type: "new", cards: 0, at: 1_000 });
  assert.equal(fresh.session, null);
  assert.deepEqual(fresh.asks, [], "it is not work");
  assert.deepEqual(fresh.answered, [{ threadId: "t1", question: "Propose alerts", at: 1_000 }]);
  const back = widgetReducer(fresh, { type: "reopen", threadId: "t1" });
  assert.equal(back.view, "chat");
  assert.deepEqual(back.session, { threadId: "t1", question: "Propose alerts", working: false });
  assert.deepEqual(back.answered, []);
});

test("a new question here keeps the finished chat it replaces as answered", () => {
  const chat = at("chat", {
    session: { threadId: "t1", question: "Propose alerts", working: false },
  });
  const next = widgetReducer(chat, {
    type: "sent",
    how: "interactive",
    threadId: "t2",
    question: "Compact my widgets",
    at: 5_000,
  });
  assert.equal(next.session?.threadId, "t2");
  assert.deepEqual(next.answered, [{ threadId: "t1", question: "Propose alerts", at: 5_000 }]);
  // A follow-up in the same thread replaces nothing.
  const same = widgetReducer(chat, {
    type: "sent",
    how: "interactive",
    threadId: "t1",
    question: "And for cost?",
    at: 5_000,
  });
  assert.deepEqual(same.answered, []);
});

test("reopening an answered chat keeps the finished one it replaces as answered", () => {
  const state = at("composer", {
    session: { threadId: "t2", question: "Compact", working: false },
    answered: [{ threadId: "t1", question: "Propose alerts", at: 1_000 }],
  });
  const back = widgetReducer(state, { type: "reopen", threadId: "t1", at: 9_000 });
  assert.equal(back.session?.threadId, "t1");
  assert.deepEqual(back.answered, [{ threadId: "t2", question: "Compact", at: 9_000 }]);
});

test("the answered chats shown: of the last ten minutes, the newest three", () => {
  const minute = 60_000;
  const answered = [5, 4, 3, 2, 12].map((ago, index) => ({
    threadId: `t${index}`,
    question: "q",
    at: 100 * minute - ago * minute,
  }));
  assert.deepEqual(
    answeredNow(answered, 100 * minute).map(({ threadId }) => threadId),
    ["t3", "t2", "t1"],
  );
});

test("Hide tucks the widget away closed; a click on the edge shows the pill only", () => {
  const tucked = widgetReducer(at("cards", { arrived: "c1" }), { type: "tuck" });
  assert.equal(tucked.tucked, true);
  assert.equal(tucked.view, "closed");
  assert.equal(tucked.arrived, null);
  const shown = widgetReducer(tucked, { type: "untuck" });
  assert.equal(shown.tucked, false);
  assert.equal(shown.view, "closed");
});

test("Cmd+E and Ask the agent from tucked away show the widget and open it in one press", () => {
  for (const type of ["toggle", "click"] as const) {
    const opened = widgetReducer(at("closed", { tucked: true }), { type, cards: 2 });
    assert.deepEqual([opened.tucked, opened.view], [false, "cards"], type);
    // A second press closes the box, and the pill stays in view.
    const closed = widgetReducer(opened, { type, cards: 2 });
    assert.deepEqual([closed.tucked, closed.view], [false, "closed"], type);
  }
  const box = widgetReducer(at("closed", { tucked: true }), { type: "toggle", cards: 0 });
  assert.deepEqual([box.tucked, box.view], [false, "composer"]);
});

test("Escape and a quick double press never leave the widget open while tucked away", () => {
  let state = widgetReducer(at("closed", { tucked: true }), { type: "toggle", cards: 1 });
  state = widgetReducer(state, { type: "toggle", cards: 1 });
  state = widgetReducer(state, { type: "toggle", cards: 1 });
  assert.deepEqual([state.tucked, state.view], [false, "cards"]);
  state = widgetReducer(state, { type: "escape" });
  assert.deepEqual([state.tucked, state.view], [false, "closed"]);
  // Hide while open closes it at once.
  state = widgetReducer(at("chat", { tucked: false }), { type: "tuck" });
  assert.deepEqual([state.tucked, state.view], [true, "closed"]);
});

test("tucked away, the widget never opens by itself: not for a card that lands, not on a reload", () => {
  const working = at("closed", {
    tucked: true,
    asks: [{ threadId: "t1", question: "Which alert is noisy?", status: null }],
  });
  const landed = widgetReducer(working, { type: "finished", threadId: "t1", cardId: "c1" });
  assert.deepEqual([landed.tucked, landed.view, landed.arrived], [true, "closed", "c1"]);
  const resumed = widgetReducer(at("closed", { tucked: true }), {
    type: "resume",
    asks: [],
    session: { threadId: "s1", question: "Fix the alert", working: true },
    awaiting: true,
  });
  assert.deepEqual([resumed.tucked, resumed.view], [true, "closed"]);
  assert.equal(resumed.session?.threadId, "s1");
});

test("tucked away, a question sent from the page works in the background and stays tucked", () => {
  const sent = widgetReducer(at("closed", { tucked: true }), {
    type: "sent",
    how: "background",
    threadId: "t1",
    question: "Which alert is noisy?",
  });
  assert.deepEqual([sent.tucked, sent.view], [true, "closed"]);
  // Working here is the member's own gesture: the small chat shows, and so does the widget.
  const here = widgetReducer(at("closed", { tucked: true }), {
    type: "sent",
    how: "interactive",
    threadId: "t2",
    question: "Fix the alert",
  });
  assert.deepEqual([here.tucked, here.view], [false, "chat"]);
});

test("a question handed to the agent (the tour's) opens the box, never the small chat or a close", () => {
  for (const view of ["closed", "cards", "composer", "chat"] as const) {
    const session = { threadId: "t1", question: "q", working: false };
    const opened = widgetReducer(at(view, { session, peek: null }), { type: "ask", cards: 0 });
    assert.equal(opened.view, "composer", view);
    assert.deepEqual(opened.session, session, "the member's chat stays, only out of view");
  }
  assert.equal(widgetReducer(CLOSED, { type: "ask", cards: 3 }).view, "cards");
  const tucked = widgetReducer(at("closed", { tucked: true }), { type: "ask", cards: 0 });
  assert.deepEqual([tucked.tucked, tucked.view], [false, "composer"]);
});
