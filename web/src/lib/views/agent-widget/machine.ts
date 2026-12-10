/**
 * The floating agent's states, as plain data: the pill is closed, shows the card stack, the composer, the expanded working state,
 * or the small chat. Questions sent in the background (Enter) work while the pill is closed; a
 * finished one brings its private card forward. Cmd+Enter works with the member here: one
 * interactive session, whose small chat opens from the pill; Escape closes it and the work goes
 * on. A page load restores the session from the member's open interactive thread. A click on the
 * pill and Cmd+E (Ctrl+E outside macOS) do the same: they open, or close what is open. They open
 * the small chat while there is a session, else the box with the waiting cards over it; New in
 * the small chat leaves the session for the box.
 */

export type WidgetView = "closed" | "cards" | "composer" | "expanded" | "chat";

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
};

export type WidgetState = {
  view: WidgetView;
  asks: Ask[];
  /** The card that a finished ask brought forward, until the member moves on. */
  arrived: string | null;
  session: Session | null;
};

export type WidgetEvent =
  | { type: "toggle"; cards: number }
  | { type: "click"; cards: number }
  /** New in the small chat: the member leaves the session, which goes on, for the box. */
  | { type: "new"; cards: number }
  | { type: "escape" }
  | {
      type: "sent";
      how: "background" | "interactive";
      threadId: string;
      question: string;
      /** A reply to this card, in the card's thread. */
      cardId?: string;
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

/** What the pill shows when the widget is closed or expanded. */
export type PillPhase = "idle" | "cards" | "working";

export const CLOSED: WidgetState = { view: "closed", asks: [], arrived: null, session: null };

const THINKING = "Thinking…";
const STATUS_LENGTH = 60;

export function widgetReducer(state: WidgetState, event: WidgetEvent): WidgetState {
  switch (event.type) {
    // A click on the pill and Cmd+E are one gesture: open, or close what is open.
    case "toggle":
    case "click":
      return { ...state, view: state.view === "closed" ? opened(state, event.cards) : "closed" };
    case "new":
      return { ...state, session: null, view: event.cards > 0 ? "cards" : "composer" };
    case "escape":
      return { ...state, view: "closed", arrived: null };
    case "sent":
      if (event.how === "interactive") {
        // Working here opens the small chat at once, so the member sees the run start; a
        // follow-up from it stays in it.
        const same = state.session?.threadId === event.threadId;
        return {
          ...state,
          view: "chat",
          session:
            same && state.session
              ? { ...state.session, working: true }
              : { threadId: event.threadId, question: event.question, working: true },
        };
      }
      return {
        ...state,
        view: "closed",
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
      const asks = state.asks.filter((ask) => ask.threadId !== event.threadId);
      if (asks.length === state.asks.length) return state;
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
      const session = state.session ?? event.session ?? null;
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

/** The pill: working while a question runs, marked while cards wait, idle otherwise. */
export function pillPhase(state: WidgetState, cards: number): PillPhase {
  if (state.asks.length > 0 || state.session?.working) return "working";
  return cards > 0 ? "cards" : "idle";
}

/**
 * Whether the pill is hidden. It hides only on the Overview while the page's own composer is on
 * the screen (`overviewComposer` true; null on any other page): that composer is the place to
 * ask, and the panel's working area shows the background work. The pill takes that work over
 * once the working area has left the screen (`workArea` false) while work runs, also when the
 * composer is still on it. The interactive session is the Overview's own conversation then.
 */
export function pillHidden(
  state: Pick<WidgetState, "asks" | "session">,
  page: { overviewComposer: boolean | null; workArea: boolean | null },
): boolean {
  if (page.overviewComposer !== true) return false;
  return !(state.asks.length > 0 && page.workArea === false);
}

/** Cmd+E on macOS, Ctrl+E elsewhere; no other modifier. */
export function isToggleKey(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  mac: boolean,
): boolean {
  if (event.key.toLowerCase() !== "e" || event.altKey || event.shiftKey) return false;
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
  if (tool && typeof tool.name === "string") return `Ran ${tool.name}`;
  return THINKING;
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
