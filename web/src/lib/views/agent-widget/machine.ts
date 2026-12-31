/**
 * The floating agent's states, as plain data: the pill is closed, shows the card stack, the composer,
 * or the small chat. Questions sent in the background (Enter) work while the pill is closed; a
 * finished one brings its private card forward. Cmd+Enter works with the member here: one
 * interactive session, whose small chat opens from the pill; Escape closes it and the work goes
 * on. A page load restores the session from the member's open interactive thread. A click on the
 * pill and Cmd+E (Ctrl+E outside macOS) do the same: they open, or close what is open. They open
 * the small chat while there is a session, else the box with the waiting cards over it; New in
 * the small chat leaves the session for the box. Hide tucks the widget away under the bottom edge
 * of the window, closed: a click on the edge shows the pill again, and Cmd+E shows it and opens it
 * in one press. Tucked away, it opens only at the member's own gesture.
 */

export type WidgetView = "closed" | "cards" | "composer" | "chat";

/** The interactive thread of this page: its first question, and whether its run works. */
export type Session = { threadId: string; question: string; working: boolean };

/**
 * Work in the background: a question in its private thread, or the replies to cards in the cards'
 * thread (`cardIds`, in the order they were sent), with the run's latest step. While the thread
 * works, those cards are out of the stack.
 */
export type Ask = {
  threadId: string;
  cardIds?: readonly string[];
  question: string;
  status: string | null;
  /** A chat the member left with New while it worked: it opens again in the small chat. */
  here?: boolean;
};

/** A chat that ended and that the member left: it stays in reach for a while. */
export type Answered = { threadId: string; question: string; at: number };

export type WidgetState = {
  view: WidgetView;
  asks: Ask[];
  /**
   * Finished chats the member left (with New, or for another question), newest first. Shown a
   * while (`answeredNow`); a click opens one again in the small chat.
   */
  answered: Answered[];
  /** The card that a finished ask brought forward, until the member moves on. */
  arrived: string | null;
  session: Session | null;
  /**
   * Background work the small chat shows to look at (a click on its chip over the box): it stays
   * background work, and the member's own session stays as it is.
   */
  peek: { threadId: string; question: string } | null;
  /** The member hid the widget: only a thin edge shows at the bottom of the window, and it is closed. */
  tucked: boolean;
};

export type WidgetEvent =
  | { type: "toggle"; cards: number }
  | { type: "click"; cards: number }
  /**
   * A question handed to the agent from elsewhere (the tour's last step): the box opens with it,
   * over the cards when some wait. It never closes the widget, and a chat stays as it is, only
   * out of view.
   */
  | { type: "ask"; cards: number }
  /** New in the small chat: the member leaves the session, which goes on, for the box. */
  | { type: "new"; cards: number; at?: number }
  /** A click on a chat the member left: it is the session again, in the small chat. */
  | { type: "reopen"; threadId: string; at?: number }
  /** A click on background work: its thread in the small chat. */
  | { type: "peek"; threadId: string }
  | { type: "escape" }
  /** Hide: the widget closes and goes under the bottom edge of the window. */
  | { type: "tuck" }
  /** A click on the edge: the pill is back, closed. */
  | { type: "untuck" }
  | {
      type: "sent";
      how: "background" | "interactive";
      threadId: string;
      question: string;
      /** A reply to this card, in the card's thread. */
      cardId?: string;
      /** When it was sent: a finished chat it replaces is answered from then. */
      at?: number;
    }
  /** The interactive thread's run started or ended. */
  | { type: "session"; threadId: string; working: boolean }
  | { type: "status"; threadId: string; status: string }
  /** `inPlace`: the Overview's panel shows the stack, so the floating view stays as it is. */
  | { type: "finished"; threadId: string; cardId: string | null; inPlace?: boolean }
  /**
   * What a page load finds on the server: the background asks still running, and the member's
   * open interactive thread, with `awaiting` when one of its approvals waits for a decision.
   */
  | { type: "resume"; asks: Ask[]; session?: Session | null; awaiting?: boolean };

/** What the pill shows while the widget is closed. */
export type PillPhase = "idle" | "cards" | "working";

export const CLOSED: WidgetState = {
  view: "closed",
  asks: [],
  answered: [],
  arrived: null,
  session: null,
  peek: null,
  tucked: false,
};

const THINKING = "Thinking…";
const STATUS_LENGTH = 60;

/** The events that are the member's own gesture: they may open the widget while it is tucked away. */
const BY_MEMBER: ReadonlySet<WidgetEvent["type"]> = new Set([
  "toggle",
  "click",
  "ask",
  "new",
  "reopen",
  "peek",
  "sent",
]);

export function widgetReducer(state: WidgetState, event: WidgetEvent): WidgetState {
  const next = step(state, event);
  if (!next.tucked || next.view === "closed") return next;
  // Tucked away, the widget opens only at the member's own gesture, and that shows it too.
  return BY_MEMBER.has(event.type) ? { ...next, tucked: false } : { ...next, view: "closed" };
}

/** Each event on its own; `widgetReducer` keeps a tucked widget closed. */
function step(state: WidgetState, event: WidgetEvent): WidgetState {
  switch (event.type) {
    // A click on the pill and Cmd+E are one gesture: open, or close what is open.
    case "toggle":
    case "click":
      return {
        ...state,
        view: state.view === "closed" ? opened(state, event.cards) : "closed",
        peek: null,
      };
    case "ask":
      return { ...state, view: event.cards > 0 ? "cards" : "composer", peek: null };
    case "new": {
      // Looking at background work: back to the box, all else as it is.
      if (state.peek) {
        return { ...state, peek: null, view: event.cards > 0 ? "cards" : "composer" };
      }
      // A chat that still works stays in sight, as work over the box.
      const left = state.session?.working
        ? [
            {
              threadId: state.session.threadId,
              question: state.session.question,
              status: null,
              here: true,
            },
          ]
        : [];
      return {
        ...state,
        asks: [...state.asks, ...left],
        answered: leaveFinished(state, event.at),
        session: null,
        view: event.cards > 0 ? "cards" : "composer",
      };
    }
    case "reopen": {
      const ask = state.asks.find((item) => item.here && item.threadId === event.threadId);
      if (ask) {
        return {
          ...state,
          asks: state.asks.filter((item) => item !== ask),
          session: { threadId: ask.threadId, question: ask.question, working: true },
          view: "chat",
        };
      }
      const done = state.answered.find((item) => item.threadId === event.threadId);
      if (!done) return state;
      return {
        ...state,
        answered: leaveFinished(
          { ...state, answered: state.answered.filter((item) => item !== done) },
          event.at,
        ),
        session: { threadId: done.threadId, question: done.question, working: false },
        view: "chat",
      };
    }
    case "peek": {
      const ask = state.asks.find((item) => item.threadId === event.threadId);
      if (!ask) return state;
      return { ...state, peek: { threadId: ask.threadId, question: ask.question }, view: "chat" };
    }
    case "escape":
      return { ...state, view: "closed", arrived: null, peek: null };
    case "tuck":
      return { ...state, view: "closed", arrived: null, peek: null, tucked: true };
    case "untuck":
      return state.tucked ? { ...state, tucked: false } : state;
    case "sent":
      if (event.how === "interactive") {
        // Working here opens the small chat at once, so the member sees the run start; a
        // follow-up from it stays in it.
        const same = state.session?.threadId === event.threadId;
        // A follow-up from background work's chat: that thread is the session from now on.
        if (state.peek?.threadId === event.threadId) {
          return {
            ...state,
            view: "chat",
            peek: null,
            asks: state.asks.filter((item) => item.threadId !== event.threadId),
            session: { threadId: event.threadId, question: state.peek.question, working: true },
          };
        }
        return {
          ...state,
          peek: null,
          view: "chat",
          answered: same ? state.answered : leaveFinished(state, event.at),
          session:
            same && state.session
              ? { ...state.session, working: true }
              : { threadId: event.threadId, question: event.question, working: true },
        };
      }
      return {
        ...state,
        view: "closed",
        peek: null,
        asks: withAsk(state.asks, event),
      };
    case "session":
      if (!state.session || state.session.threadId !== event.threadId) return state;
      if (state.session.working === event.working) return state;
      return { ...state, session: { ...state.session, working: event.working } };
    case "status": {
      const ask = state.asks.find((candidate) => candidate.threadId === event.threadId);
      if (!ask || ask.status === event.status) return state;
      return {
        ...state,
        asks: state.asks.map((candidate) =>
          candidate === ask ? { ...candidate, status: event.status } : candidate,
        ),
      };
    }
    case "finished": {
      const ended = state.asks.find((ask) => ask.threadId === event.threadId);
      if (!ended) return state;
      const asks = state.asks.filter((ask) => ask !== ended);
      // Its chat shows: it stays, with the answer, and the card waits for the next open.
      if (state.peek?.threadId === ended.threadId) {
        return { ...state, asks, arrived: event.cardId };
      }
      // A chat the member left has its answer in the chat, not in a card: the next open shows it.
      if (ended.here) {
        const session = state.session ?? {
          threadId: ended.threadId,
          question: ended.question,
          working: false,
        };
        return { ...state, asks, session };
      }
      return {
        ...state,
        asks,
        // With no card to bring forward there is nothing to open.
        view: event.inPlace || event.cardId === null ? state.view : "cards",
        arrived: event.cardId,
      };
    }
    case "resume": {
      const known = new Set(state.asks.map((ask) => ask.threadId));
      const added = event.asks.filter((ask) => !known.has(ask.threadId));
      // The session lives in this tab's state: after a reload it comes back from the thread. An
      // approval that waits opens the small chat, the only place to approve or deny it.
      const resumed = event.session && !known.has(event.session.threadId) ? event.session : null;
      const session = state.session ?? resumed;
      const restored = session !== state.session;
      if (added.length === 0 && !restored) return state;
      return {
        ...state,
        asks: added.length ? [...state.asks, ...added] : state.asks,
        session,
        view: restored && event.awaiting && state.view === "closed" ? "chat" : state.view,
      };
    }
  }
}

/** How long a finished chat the member left stays in reach, and how many do. */
export const ANSWERED_MS = 10 * 60_000;
const ANSWERED_MAX = 3;

/** The session, when it is a finished chat the member leaves, joins the answered ones. */
function leaveFinished(state: WidgetState, at = Date.now()): Answered[] {
  const left = state.session;
  if (!left || left.working) return state.answered;
  const others = state.answered.filter((item) => item.threadId !== left.threadId);
  return [{ threadId: left.threadId, question: left.question, at }, ...others].slice(
    0,
    ANSWERED_MAX,
  );
}

/** The answered chats to show now: of the last `ANSWERED_MS`, newest first, three at most. */
export function answeredNow(answered: readonly Answered[], now: number): Answered[] {
  return answered
    .filter((item) => now - item.at < ANSWERED_MS)
    .sort((a, b) => b.at - a.at)
    .slice(0, ANSWERED_MAX);
}

/** The pill: working while a question runs, marked while cards wait, idle otherwise. */
export function pillPhase(state: WidgetState, cards: number): PillPhase {
  if (state.asks.length > 0 || state.session?.working) return "working";
  return cards > 0 ? "cards" : "idle";
}

/**
 * Cmd+E on macOS, Ctrl+E elsewhere; no other modifier. The type says `key` is always set, but
 * browser autofill sends a keydown without one.
 */
export function isToggleKey(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  mac: boolean,
): boolean {
  if (event.key?.toLowerCase() !== "e" || event.altKey || event.shiftKey) return false;
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/**
 * New in the small chat: Cmd+Shift+O on macOS, Ctrl+Shift+O elsewhere, as chat apps have it.
 * Cmd+N is the browser's own (a new window) and never reaches the page.
 */
export function isNewChatKey(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  mac: boolean,
): boolean {
  if (event.key?.toLowerCase() !== "o" || !event.shiftKey || event.altKey) return false;
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/**
 * Whether the widget takes the shortcut with this focus: not while the member types in a text
 * field of the page, but yes in the widget's own composer.
 */
export function ownsShortcut(
  focus: { tagName: string; isContentEditable: boolean; inWidget: boolean } | null,
): boolean {
  if (!focus || focus.inWidget) return true;
  const typing =
    focus.isContentEditable ||
    focus.tagName === "INPUT" ||
    focus.tagName === "TEXTAREA" ||
    focus.tagName === "SELECT";
  return !typing;
}

/** The run's latest step in a few words: its last tool call, the start of its text, or thinking. */
export function askStatus(
  messages: readonly { author: string; parts: readonly unknown[] }[],
): string {
  const last = messages.findLast((message) => message.author === "agent");
  if (!last || last.parts.some((part) => typeOf(part) === "ack")) return THINKING;
  const tool = last.parts.findLast((part) => typeOf(part) === "tool") as
    | { name?: unknown }
    | undefined;
  const text = last.parts
    .flatMap((part) =>
      typeOf(part) === "text" ? [String((part as { text?: unknown }).text ?? "")] : [],
    )
    .join(" ")
    .trim();
  if (text) return firstSentence(text);
  if (tool && typeof tool.name === "string") {
    // Every step since the member's latest message: a run may write more than one message.
    const since = messages.findLastIndex((message) => message.author !== "agent") + 1;
    const steps = messages
      .slice(since)
      .flatMap((message) => message.parts)
      .filter((part) => typeOf(part) === "tool").length;
    return `${toolWords(tool.name)} · step ${steps}`;
  }
  return THINKING;
}

/** What the pill can say; the first that holds wins (`pillText`). */
export type PillFacts = {
  /** The operation that waits for the member's OK; "" when its name is unknown. */
  approval: string | null;
  /** The latest step of each work that runs, the chat's first. */
  working: readonly (string | null)[];
  /** What just ended, for a few seconds. */
  done: string | null;
  /** A chat waits with its answer. */
  chat: boolean;
  cards: number;
  /** The card on top of the pile: its title, and whether it waits for a decision. */
  card?: { title: string; decide: boolean } | null;
  /** The pile shows on the pill itself: it counts the cards, and names none. */
  holdsPile?: boolean;
  /** The step of the project's setup that is to do: nothing of the agent waits, but not all is done. */
  setup?: {
    title: string;
    index: number;
    total: number;
    /** Its card is on this page: the pill does not say it again. */
    here: boolean;
  } | null;
  /** Which of `IDLE_LINES` an idle pill says: the pill takes turns between them. */
  idle: number;
};

/** What an idle pill says: that nothing waits, and that the agent is there. */
export const IDLE_LINES = [
  "All good. Want something?",
  "Nothing waits for you",
  "All quiet. Ask me anything",
] as const;

/**
 * The pill's words: the agent blocked on the member, then its work, then what just ended, then a
 * chat, then the cards, then the step of the setup, then something to tell it on this page.
 */
export function pillText(facts: PillFacts): string {
  if (facts.approval !== null) {
    const what = facts.approval.split("_").join(" ");
    return what
      ? `Waiting for your OK · ${what.charAt(0).toUpperCase()}${what.slice(1)}`
      : "Waiting for your OK";
  }
  if (facts.working.length > 1) return `${facts.working.length} at work`;
  if (facts.working.length === 1) return facts.working[0] ?? "Starting…";
  if (facts.done !== null) return facts.done ? `Done · ${facts.done}` : "Done";
  if (facts.chat) return "Back to the chat";
  if (facts.cards > 0) {
    if (facts.holdsPile)
      return facts.cards === 1 ? "1 card for you" : `${facts.cards} cards for you`;
    if (!facts.card) return facts.cards === 1 ? "A card waits" : `${facts.cards} cards wait`;
    return `${facts.card.decide ? "Decide" : "Read"}: ${facts.card.title}`;
  }
  if (facts.setup) {
    if (facts.setup.here) return "Ask the agent";
    return `Setup ${facts.setup.index} of ${facts.setup.total} · ${facts.setup.title}`;
  }
  return IDLE_LINES[facts.idle % IDLE_LINES.length] ?? IDLE_LINES[0];
}

/** How many more cards wait than the one the pill names; 0 when it names none. */
export function pillMore(facts: PillFacts): number {
  const first =
    facts.approval === null &&
    facts.working.length === 0 &&
    facts.done === null &&
    !facts.chat &&
    !facts.holdsPile &&
    Boolean(facts.card);
  return first ? Math.max(0, facts.cards - 1) : 0;
}

/** The verb at the head of an operation id, as what the agent is doing. */
const DOING: Readonly<Record<string, string>> = {
  list: "Listing",
  get: "Reading",
  read: "Reading",
  describe: "Reading",
  query: "Querying",
  search: "Searching",
  compare: "Comparing",
  run: "Running",
  test: "Testing",
  change: "Changing",
  create: "Creating",
  delete: "Deleting",
  save: "Saving",
  set: "Setting",
  send: "Sending",
  ask: "Asking",
};

/** `get_trace_conversation` as "Reading trace conversation"; the tool search in plain words. */
function toolWords(name: string): string {
  if (name === "search_capabilities") return "Looking for tools";
  const [verb = "", ...rest] = name.split("_");
  const doing = DOING[verb];
  return doing ? `${doing} ${rest.join(" ")}`.trim() : `Using ${name.split("_").join(" ")}`;
}

/**
 * One ask per thread. A reply in a thread that still works joins its ask: the run works on every
 * card it was sent for, and the latest words show.
 */
function withAsk(
  asks: readonly Ask[],
  event: { threadId: string; question: string; cardId?: string },
): Ask[] {
  const before = asks.find((ask) => ask.threadId === event.threadId);
  const cardIds = [...(before?.cardIds ?? [])];
  if (event.cardId && !cardIds.includes(event.cardId)) cardIds.push(event.cardId);
  return [
    ...asks.filter((ask) => ask !== before),
    {
      threadId: event.threadId,
      ...(cardIds.length > 0 ? { cardIds } : {}),
      question: event.question,
      status: null,
    },
  ];
}

/**
 * Where the pill or Cmd+E opens: the small chat while the member has a session, else the box,
 * with the waiting cards over it. Background work needs no place: the pill shows it.
 */
function opened(state: WidgetState, cards: number): WidgetView {
  if (state.session) return "chat";
  return cards > 0 ? "cards" : "composer";
}

function typeOf(part: unknown): unknown {
  return typeof part === "object" && part !== null ? (part as { type?: unknown }).type : undefined;
}

function firstSentence(text: string): string {
  const line = text.replace(/\s+/g, " ");
  const end = line.search(/[.!?](\s|$)/);
  const sentence = end >= 0 ? line.slice(0, end + 1) : line;
  return sentence.length > STATUS_LENGTH
    ? `${sentence.slice(0, STATUS_LENGTH - 1).trimEnd()}…`
    : sentence;
}
