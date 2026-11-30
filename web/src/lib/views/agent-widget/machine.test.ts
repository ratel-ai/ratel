import assert from "node:assert/strict";
import { test } from "node:test";
import {
  askStatus,
  CLOSED,
  isToggleKey,
  ownsShortcut,
  pillPhase,
  type WidgetState,
  widgetReducer,
} from "./machine";

const at = (view: WidgetState["view"], over: Partial<WidgetState> = {}): WidgetState => ({
  ...CLOSED,
  view,
  ...over,
});

test("the first Cmd+E with cards waiting opens the stack, the second the composer, the third closes", () => {
  const cards = widgetReducer(CLOSED, { type: "toggle", cards: 2 });
  assert.equal(cards.view, "cards");
  const composer = widgetReducer(cards, { type: "toggle", cards: 2 });
  assert.equal(composer.view, "composer");
  assert.equal(widgetReducer(composer, { type: "toggle", cards: 2 }).view, "closed");
});

test("the first Cmd+E with no card opens the composer", () => {
  assert.equal(widgetReducer(CLOSED, { type: "toggle", cards: 0 }).view, "composer");
});

test("Escape closes any open view", () => {
  for (const view of ["cards", "composer", "expanded"] as const) {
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

test("Cmd+Enter sends and leaves for the thread: the composer closes, nothing works here", () => {
  const sent = widgetReducer(at("composer"), {
    type: "sent",
    how: "open",
    threadId: "t1",
    question: "Which alert is noisy?",
  });
  assert.equal(sent.view, "closed");
  assert.deepEqual(sent.asks, []);
});

test("a click on the working pill expands it; a second click closes it", () => {
  const working = at("closed", { asks: [{ threadId: "t1", question: "Q", status: "Reading" }] });
  const expanded = widgetReducer(working, { type: "click", cards: 0 });
  assert.equal(expanded.view, "expanded");
  assert.equal(pillPhase(expanded, 0), "working");
  assert.equal(widgetReducer(expanded, { type: "click", cards: 0 }).view, "closed");
});

test("a click on the idle pill opens what Cmd+E opens", () => {
  assert.equal(widgetReducer(CLOSED, { type: "click", cards: 1 }).view, "cards");
  assert.equal(widgetReducer(CLOSED, { type: "click", cards: 0 }).view, "composer");
});

test("a finished ask brings its private card forward on the open stack", () => {
  const working = at("expanded", {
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
    "Ran list_traces",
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
