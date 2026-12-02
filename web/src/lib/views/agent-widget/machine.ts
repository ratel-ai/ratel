/**
 * The floating agent's states (plan decisions floating-agent and floating-agent-interactive), as
 * plain data: the pill is closed, shows the card stack, the composer, the expanded working state,
 * or the small chat. Questions sent in the background (Enter) work while the pill is closed; a
 * finished one brings its private card forward. Cmd+Enter works with the member here: one
 * interactive session, whose small chat opens from the pill; Escape closes it and the work goes
 * on. A page load restores the session from the member's open interactive thread. Cmd+E (Ctrl+E outside macOS) opens the stack when cards wait, then the composer, then closes.
 */

export type WidgetView = "closed" | "cards" | "composer" | "expanded" | "chat";

/** The interactive thread of this page: its first question, and whether its run works. */
export type Session = { threadId: string; question: string; working: boolean };

/** A question sent in the background: its private thread and the run's latest step. */
export type Ask = { threadId: string; question: string; status: string | null };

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
  | { type: "escape" }
  | { type: "sent"; how: "background" | "interactive"; threadId: string; question: string }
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
    case "toggle":
      return { ...state, view: toggled(state.view, event.cards) };
    case "click":
      if (state.view === "closed" && state.session) return { ...state, view: "chat" };
      if (state.view === "closed" && state.asks.length > 0) return { ...state, view: "expanded" };
      if (state.view === "expanded" || state.view === "chat") return { ...state, view: "closed" };
      return { ...state, view: toggled(state.view, event.cards) };
    case "escape":
      return { ...state, view: "closed", arrived: null };
    case "sent":
      if (event.how === "interactive") {
        // A follow-up from the small chat stays in it; a new session starts from the composer.
        const same = state.session?.threadId === event.threadId;
        return {
          ...state,
          view: same && state.view === "chat" ? "chat" : "closed",
          session:
            same && state.session
              ? { ...state.session, working: true }
              : { threadId: event.threadId, question: event.question, working: true },
        };
      }
      return {
        ...state,
        view: "closed",
        asks: [...state.asks, { threadId: event.threadId, question: event.question, status: null }],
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
        view: event.inPlace ? state.view : "cards",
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

function toggled(view: WidgetView, cards: number): WidgetView {
  switch (view) {
    case "closed":
    case "expanded":
    case "chat":
      return cards > 0 ? "cards" : "composer";
    case "cards":
      return "composer";
    case "composer":
      return "closed";
  }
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
