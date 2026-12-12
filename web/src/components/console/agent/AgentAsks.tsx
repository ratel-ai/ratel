"use client";

import { closeToast, toast } from "@ratel/design-system/toast";
import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  type Dispatch,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  approveAgentActionAction,
  askAgentInBackgroundAction,
  askAgentInteractivelyAction,
  denyAgentActionAction,
  listAgentThreadsAction,
  readAgentThreadAction,
  sendAgentMessageAction,
} from "@/app/(console)/project/[projectId]/agent/actions";
import {
  actOnAgentCardAction,
  listAgentCardsAction,
} from "@/app/(console)/project/[projectId]/agent/card-actions";
import { askOverviewAction } from "@/app/(console)/project/[projectId]/agent/overview-actions";
import { readStoredFlag, writeStoredFlag } from "@/components/console/health/use-stored-flag";
import type { ApprovalDto, MessageDto } from "@/lib/agents/threads/dto";
import { tuckedKey } from "@/lib/views/agent-widget/edge";
import {
  askStatus,
  CLOSED,
  type WidgetEvent,
  type WidgetState,
  widgetReducer,
} from "@/lib/views/agent-widget/machine";
import { type DismissItem, dismissStore } from "@/lib/views/home/dismiss-storage";
import { doneNote } from "@/lib/views/home/done-note";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { createDismissQueue, type DismissSnapshot } from "@/lib/views/home/pending-dismiss";
import { AgentCardMinimize, type CardMinimizePath, isCompact, workSpot } from "./AgentCardMinimize";
import type { WorkItem } from "./AgentWorkingArea";
import type { CardActInput, CardActResult, CardDismissAction } from "./NeedsYouCards";
import { useAgentPageContext, usePageCommandRunner } from "./PageContext";
import { lightUp } from "./page-effects";
import { type CardRevisions, useCardRevisions } from "./useCardRevisions";

/** The rhythm of the shell's other reads (the analysis freshness): the waiting cards. */
const CARDS_POLL_MS = 30_000;
/** While a question works: its status line and its end. */
const ASK_POLL_MS = 3_000;
/** The interactive thread, while it works or its small chat shows: the member watches it. */
const SESSION_POLL_MS = 1_500;

/** After this many reads of a working thread that fail in a row, its work is given up. */
const MAX_FAILED_READS = 5;

/** What a card action or a reply says when its request did not get through. */
const REQUEST_FAILED = "Could not reach the server. Check your connection and try again.";

/** No card is dismissed and no dismiss failed. */
const NO_DISMISSAL: DismissSnapshot = { hidden: [], errors: {} };

/** The interactive thread as the small chat shows it. */
export type SessionThread = {
  threadId: string;
  messages: MessageDto[];
  approvals: ApprovalDto[];
  open: boolean;
  failure: string | null;
};

export type AgentAsks = {
  projectId: string;
  /** The member who looks at the page; null when unknown. */
  viewerId: string | null;
  state: WidgetState;
  dispatch: Dispatch<WidgetEvent>;
  /** The member's cards that wait for them, the card that just arrived first. */
  waiting: NeedsYouCard[];
  /** The cards were read once: before, the page shows what the server read. */
  loaded: boolean;
  sending: boolean;
  error: string | null;
  /**
   * Enter: a private background ask, answered with a card. Cmd+Enter: work with the member on
   * this page, in the interactive session (a follow-up from the small chat goes to the same one).
   */
  ask(text: string, how: "background" | "interactive"): Promise<boolean>;
  /** The interactive session's thread, as last read. */
  session: SessionThread | null;
  /** Approve or deny a change that the session's run waits on. */
  decide(approvalId: string, decision: "approve" | "deny"): Promise<string | null>;
  /**
   * Accept, Ok or Not now on a card. A toast then says what it came to ("Alert created", "Marked
   * as read"), with the card's thread; `quiet` for a surface that says it itself (the Overview's
   * done line).
   */
  act(cardId: string, input: CardActInput, options?: { quiet?: boolean }): Promise<CardActResult>;
  /**
   * Dismiss a card with Undo: it leaves `waiting` at once, and its action (reject or skip) is
   * sent when the Undo toast closes, or when the page goes away.
   */
  dismiss(card: NeedsYouCard, action: CardDismissAction): void;
  /**
   * The cards that are out of `waiting` for now (dismissed, or the agent works on a reply to
   * them): also out of a list the server read before.
   */
  away: readonly string[];
  /** Why a card's dismiss did not go through, by card id: the card is back in `waiting`. */
  dismissErrors: Readonly<Record<string, string>>;
  /**
   * The card the agent's text box answers now, or null. One card at a time; a card that leaves
   * `waiting` loses the link. The mount point moves the focus to its text box.
   */
  replyTo: NeedsYouCard | null;
  linkReply(card: NeedsYouCard): void;
  unlinkReply(): void;
  /**
   * Send the text box's words to the linked card's thread. The agent works on them in the
   * background, as on a background question: the card leaves `waiting` (from `source`, the card
   * as the member sees it, it goes to where the page shows the work: the Overview's working area,
   * or the floating agent's pill) and comes back when the run ends, if it is still open. False,
   * with `error`, when the send fails: the link, the text and the card stay.
   */
  sendReply(text: string, source: Element | null): Promise<boolean>;
  /** A card becomes its mini card now: the working area has its room already. */
  minimizing: boolean;
  /** What the agent works on in the background: one item per thread. */
  work: readonly WorkItem[];
  /**
   * The Overview's working area is whole on the screen; false once the member scrolled it away
   * while work runs (the pill shows the work then); null when the page has none.
   */
  overviewWorkArea: boolean | null;
  setOverviewWorkArea(onScreen: boolean | null): void;
  /** The Overview's composer is on screen (the pill hides); null on any other page. */
  overviewComposer: boolean | null;
  setOverviewComposer(onScreen: boolean | null): void;
  /**
   * The Overview works as a setup (`overviewSetup`), set by its panel while it shows: a background
   * ask then knows the cards in view and answers with cards (`askOverviewAction`), an accept sends
   * the card as the member read it, and what it touched lights up in the side column.
   */
  setOverviewSetup(on: boolean): void;
  /** The Overview shows the cards itself (`overviewSetup`): the floating agent opens on its box. */
  overviewSetup: boolean;
  /** Read the member's cards again now; the list read. */
  refresh(): Promise<NeedsYouCard[]>;
  /**
   * A Reply asks for the card's next version (`overviewSetup`), on every page: the card stays
   * and shimmers, and its next version (or the agent's answer why not) takes its place.
   */
  cardVersions: boolean;
  revisions: CardRevisions;
  /**
   * The card in front of the pile, one for the page's pile and the HUD's: a card the member brought
   * to the front in one is in front in the other. Null until a pile says.
   */
  pileFront: string | null;
  setPileFront(cardId: string): void;
};

const Context = createContext<AgentAsks | null>(null);

/** The agent asks of the open project, if the `agents` flag shows the agent here. */
export function useAgentAsks(): AgentAsks | null {
  return useContext(Context);
}

/**
 * One state for every surface of the project agent on a page (plan decision floating-agent): the
 * waiting cards, the questions that work in the background and the widget's view. The floating
 * pill and the Overview's panel share it, so a question asked in one shows its work in the other,
 * and a card dismissed in one leaves both. A dismissed card's action waits for its Undo toast
 * (`pending-dismiss`); the cards' poll never brings such a card back. A reply to a card works as a
 * background question in the card's thread: the card goes to where the page shows background
 * work (`AgentCardMinimize`: the Overview's working area, or the floating agent's pill), stays out
 * of the stack while the run works, and comes back from there at its end.
 * It reads the cards at the shell's rhythm and the running questions every 3 seconds, both only
 * while the tab shows.
 */
export function AgentAsksProvider({
  projectId,
  userId,
  enabled,
  cardVersions = false,
  children,
}: {
  projectId: string;
  /** The member: a dismiss kept for the next page is theirs alone. Null: nothing is kept. */
  userId: string | null;
  /**
   * The `agents` switch for the project's organization. The shell learns it after the page has
   * started, so the provider is always mounted around the page and only its engine, a sibling of
   * the page, comes and goes: turning it on never mounts the page again.
   */
  enabled: boolean;
  /** The `overviewSetup` switch for this organization: a Reply asks for the card's next version. */
  cardVersions?: boolean;
  children: ReactNode;
}) {
  const [value, setValue] = useState<AgentAsks | null>(null);
  return (
    <Context.Provider value={enabled ? value : null}>
      {children}
      {enabled ? (
        <AgentAsksEngine
          // Another project or member: its own cards, work and dismissals, from the start.
          key={`${projectId}:${userId ?? ""}`}
          projectId={projectId}
          userId={userId}
          cardVersions={cardVersions}
          onValue={setValue}
        />
      ) : null}
    </Context.Provider>
  );
}

/** The provider's state and reads. It hands its value up before the browser paints. */
function AgentAsksEngine({
  projectId,
  userId,
  cardVersions,
  onValue,
}: {
  projectId: string;
  userId: string | null;
  cardVersions: boolean;
  onValue: (value: AgentAsks | null) => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const pageContext = useAgentPageContext();
  const [state, dispatch] = useReducer(widgetReducer, CLOSED);
  useTuckedPreference(tuckedKey(userId), state.tucked, dispatch);
  const [session, setSession] = useState<SessionThread | null>(null);
  const [cards, setCards] = useState<NeedsYouCard[] | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overviewComposer, setOverviewComposer] = useState<boolean | null>(null);
  const [dismissal, setDismissal] = useState(NO_DISMISSAL);
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [pileFront, setPileFront] = useState<string | null>(null);
  const [overviewWorkArea, setOverviewWorkArea] = useState<boolean | null>(null);
  const [leaving, setLeaving] = useState<CardMinimizePath | null>(null);
  // A card on its way back to the stack, from where its work showed.
  const [comeback, setComeback] = useState<CardMinimizePath | null>(null);
  const composerOnScreen = useRef(overviewComposer);
  composerOnScreen.current = overviewComposer;
  const [overviewSetup, setOverviewSetup] = useState(false);
  // Read when a background ask ends: the setup Overview shows its cards itself.
  const overviewSetupNow = useRef(false);
  overviewSetupNow.current = overviewSetup;

  const loadCards = useCallback(async () => {
    const listed = await listAgentCardsAction({ projectId });
    if (listed.ok) setCards(listed.cards);
    return listed.ok ? listed.cards : [];
  }, [projectId]);
  // A Reply's card and its next version, on every page (`overviewSetup`).
  const revisions = useCardRevisions(projectId, loadCards);

  // The dismissed cards whose action waits for the Undo toast. Each action names its project, so
  // one queue serves the provider's whole life.
  const reload = useRef(loadCards);
  reload.current = loadCards;
  /** The Undo toast of each dismiss that still waits, by card id. */
  const undoToasts = useRef(new Map<string, string>());
  const [dismissals] = useState(() =>
    createDismissQueue<DismissItem>({
      send: async ({ projectId: project, cardId, action }) => {
        const acted = await actOnAgentCardAction({ projectId: project, cardId, action });
        void reload.current();
        return acted.ok ? { ok: true } : { ok: false, error: acted.error };
      },
      onChange: setDismissal,
      // The action goes out (the page goes away): Undo comes too late, so its toast closes.
      onSend: (cardId) => {
        const toastId = undoToasts.current.get(cardId);
        undoToasts.current.delete(cardId);
        if (toastId) closeToast(toastId);
      },
      store: userId ? dismissStore(() => window.sessionStorage, userId) : undefined,
    }),
  );
  // A dismiss that still waits is sent when the page or the project's shell goes away. A request
  // that starts in an unload may not leave the browser: what a page left behind is sent here, and
  // again when the browser brings this page back from its cache. A dismiss never runs twice: one
  // whose card is not in the member's list any more arrived, and is not sent again.
  useEffect(() => {
    const lists = new Map<string, ReturnType<typeof listAgentCardsAction>>();
    const isOpen = async (item: DismissItem) => {
      const listed =
        lists.get(item.projectId) ?? listAgentCardsAction({ projectId: item.projectId });
      lists.set(item.projectId, listed);
      const answer = await listed;
      // Without the list nobody knows: the dismiss is sent.
      return (
        !answer.ok ||
        answer.cards.some((card) => card.id === item.cardId && card.actions.length > 0)
      );
    };
    const resume = () => {
      lists.clear();
      void dismissals.resume(isOpen);
    };
    const flush = () => dismissals.flush();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) resume();
    };
    resume();
    window.addEventListener("pagehide", flush);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("pageshow", onPageShow);
      flush();
    };
  }, [dismissals]);

  // The cards now, then at the shell's rhythm; the questions still running; and the member's
  // open interactive thread, so a reload (or a second tab) keeps the session and its approvals.
  useEffect(() => {
    let stopped = false;
    void loadCards();
    void (async () => {
      const listed = await listAgentThreadsAction({ projectId, status: "open" });
      if (!listed.ok || stopped) return;
      const mine = listed.threads.filter((thread) => thread.private);
      const asks = mine
        // An interactive thread is not a background ask: it gives no card.
        .filter((thread) => thread.mode !== "interactive")
        .map((thread) => ({ threadId: thread.id, question: thread.title, status: null }));
      // The list is newest first: the member's latest interactive thread that still works.
      const live = mine.find((thread) => thread.mode === "interactive");
      const read = live ? await readAgentThreadAction({ projectId, threadId: live.id }) : null;
      if (stopped || (!asks.length && !live)) return;
      dispatch({
        type: "resume",
        asks,
        session: live ? { threadId: live.id, question: live.title, working: true } : null,
        // A thread read shows an approval as pending only while its run still waits for it.
        awaiting: read?.ok === true && read.approvals.some((a) => a.status === "pending"),
      });
    })();
    const stop = whileVisible(() => void loadCards(), CARDS_POLL_MS);
    return () => {
      stopped = true;
      stop();
    };
  }, [projectId, loadCards]);

  // Each running question or reply: its latest step, and its card once it ends (the private card
  // of a question; the card a reply answered, if it still waits).
  const running = state.asks.map((ask) => ask.threadId).join(",");
  const asksNow = useRef(state.asks);
  asksNow.current = state.asks;
  const failedReads = useRef(new Map<string, number>());
  useEffect(() => {
    if (!running) return;
    // The work of a thread is over: its card comes forward (the last card a reply answered that
    // still waits, else a waiting card of the thread), and a problem is said.
    const end = async (
      threadId: string,
      problem: { title: string; description?: string } | null,
    ) => {
      // Where the work shows now: the card comes back from there.
      const spot = workSpot(threadId);
      const listed = await loadCards().catch(() => []);
      const ask = asksNow.current.find((candidate) => candidate.threadId === threadId);
      const answered = ask?.cardIds ?? [];
      const waits = listed.filter((candidate) => candidate.actions.length > 0);
      const card =
        waits.findLast((candidate) => answered.includes(candidate.id)) ??
        waits.find((candidate) => candidate.threadId === threadId);
      dispatch({
        type: "finished",
        threadId,
        cardId: card?.id ?? null,
        // The answer shows where the page has it: in the Overview's own stack, or by its composer.
        inPlace: overviewSetupNow.current || composerOnScreen.current === true,
      });
      if (card && answered.includes(card.id)) {
        // The mini card's own words, so the copy starts as the mini card it takes the place of.
        setComeback({
          card,
          text: ask?.question ?? "",
          cardBox: null,
          compact: false,
          spot,
          back: true,
        });
      }
      if (problem) toast({ tone: "danger", source: "agent", ...problem });
    };
    const check = async () => {
      for (const threadId of running.split(",")) {
        const read = await readAgentThreadAction({ projectId, threadId }).catch(() => null);
        if (!read?.ok) {
          // A read that keeps failing never ends by itself: give the work up, and say so.
          const failed = (failedReads.current.get(threadId) ?? 0) + 1;
          failedReads.current.set(threadId, failed);
          if (failed < MAX_FAILED_READS) continue;
          failedReads.current.delete(threadId);
          await end(threadId, {
            title: "Could not read the agent's work",
            description: "Its cards are back in the stack. Open the thread to see how it went.",
          });
          continue;
        }
        failedReads.current.delete(threadId);
        if (read.thread.open) {
          // A chat the member left may wait for their approval: it says so, not its last step.
          const status = read.approvals.some((approval) => approval.status === "pending")
            ? "Waits for your approval"
            : askStatus(read.messages);
          dispatch({ type: "status", threadId, status });
          continue;
        }
        // A reply's run that failed says so: a question's failure comes back as its card.
        const replied = asksNow.current.find((ask) => ask.threadId === threadId)?.cardIds?.length;
        await end(
          threadId,
          replied && read.thread.lastError
            ? { title: "The agent could not finish its work", description: read.thread.lastError }
            : null,
        );
      }
    };
    return whileVisible(() => void check(), ASK_POLL_MS);
  }, [running, projectId, loadCards]);

  // The interactive session: its thread while it works or its chat shows, and the agent's page
  // commands run on this page while it works.
  // Background work the small chat shows (`peek`) is read the same way, while it shows.
  const sessionId = state.session?.threadId ?? null;
  const shownId = (state.view === "chat" ? state.peek?.threadId : null) ?? sessionId;
  const sessionWorking = state.session?.working === true;
  const watching = sessionWorking || state.view === "chat";
  // A chat's turn that ends may have proposed cards (with the setup): read them at once.
  const chatWorked = useRef(sessionWorking);
  useEffect(() => {
    const ended = chatWorked.current && !sessionWorking;
    chatWorked.current = sessionWorking;
    if (ended) void loadCards();
  }, [sessionWorking, loadCards]);
  const readSession = useCallback(async () => {
    if (!shownId) return;
    const read = await readAgentThreadAction({ projectId, threadId: shownId });
    if (!read.ok) return;
    setSession({
      threadId: shownId,
      messages: read.messages,
      approvals: read.approvals,
      open: read.thread.open,
      failure: read.thread.lastError,
    });
    dispatch({ type: "session", threadId: shownId, working: read.thread.open });
  }, [projectId, shownId]);
  useEffect(() => {
    if (!shownId || !watching) return;
    void readSession();
    return whileVisible(() => void readSession(), SESSION_POLL_MS);
  }, [shownId, watching, readSession]);
  // While the run waits for the member's approval it sends no page command: the page asks for
  // none then.
  const awaitingApproval =
    session?.threadId === sessionId &&
    session.approvals.some((approval) => approval.status === "pending");
  usePageCommandRunner(projectId, sessionId, sessionWorking && !awaitingApproval);

  const ask = useCallback(
    async (text: string, how: "background" | "interactive") => {
      setSending(true);
      setError(null);
      // A follow-up from the small chat goes on in the session's thread.
      const followUp = how === "interactive" && state.view === "chat" ? shownId : null;
      const sent =
        how === "background" && overviewSetup
          ? await askOverviewAction({
              projectId,
              text,
              cardIds: (cards ?? []).map((card) => card.id),
            })
          : how === "background"
            ? await askAgentInBackgroundAction({ projectId, text })
            : await askAgentInteractivelyAction({
                projectId,
                text,
                ...(followUp ? { threadId: followUp } : {}),
                page: pageContext(),
              });
      setSending(false);
      if (!sent.ok) {
        setError(sent.error);
        return false;
      }
      dispatch({ type: "sent", how, threadId: sent.threadId, question: text, at: Date.now() });
      return true;
    },
    [projectId, pageContext, state.view, shownId, overviewSetup, cards],
  );

  const decide = useCallback(
    async (approvalId: string, decision: "approve" | "deny") => {
      if (!shownId) return "No session.";
      const input = { projectId, threadId: shownId, approvalId };
      const decided =
        decision === "approve"
          ? await approveAgentActionAction(input)
          : await denyAgentActionAction(input);
      await readSession();
      // An approved change may be on this page: show it.
      if (decided.ok && decision === "approve") router.refresh();
      return decided.ok ? null : decided.error;
    },
    [projectId, shownId, readSession, router],
  );

  const act = useCallback(
    async (cardId: string, input: CardActInput, options?: { quiet?: boolean }) => {
      dismissals.clearError(cardId);
      try {
        // On the Overview's setup an accept carries the card as the member read it: a card
        // rewritten since is refused, not applied.
        const seen = overviewSetup ? cards?.find((card) => card.id === cardId)?.seen : undefined;
        const result = await actOnAgentCardAction({
          projectId,
          cardId,
          ...input,
          ...(seen ? { seen } : {}),
        });
        await loadCards();
        if (overviewSetup && result.ok) lightUp(result.card.effects);
        const note = result.ok && !options?.quiet ? doneNote(result.card) : null;
        if (note) {
          toast({
            source: "agent",
            tone: note.kind === "applying" ? "neutral" : "success",
            title: note.word,
            description: note.title,
            action: { label: "Open thread", onClick: () => router.push(note.href) },
          });
        }
        return result;
      } catch {
        // The request itself failed (offline): the card stays, with why.
        return { ok: false as const, error: REQUEST_FAILED };
      }
    },
    [projectId, loadCards, dismissals, overviewSetup, cards, router],
  );

  const dismiss = useCallback(
    (card: NeedsYouCard, action: CardDismissAction) => {
      dismissals.add(card.id, { userId: userId ?? "", projectId, cardId: card.id, action });
      const toastId = toast({
        source: "agent",
        title: `Dismissed "${card.title}"`,
        action: { label: "Undo", onClick: () => dismissals.undo(card.id) },
        // After Undo nothing waits, so this sends nothing.
        onClose: () => {
          if (undoToasts.current.get(card.id) === toastId) undoToasts.current.delete(card.id);
          void dismissals.commit(card.id);
        },
      });
      undoToasts.current.set(card.id, toastId);
    },
    [projectId, userId, dismissals],
  );

  const linkReply = useCallback((card: NeedsYouCard) => {
    setError(null);
    setReplyToId(card.id);
  }, []);
  const unlinkReply = useCallback(() => setReplyToId(null), []);

  // Out of the stack for now: dismissed, about to be a mini card, or at work in the background.
  const away = useMemo(
    () => [
      ...dismissal.hidden,
      ...(leaving ? [leaving.card.id] : []),
      ...state.asks.flatMap((ask) => ask.cardIds ?? []),
    ],
    [dismissal.hidden, leaving, state.asks],
  );
  const waiting = useMemo(() => {
    const hidden = new Set(away);
    const open = (cards ?? []).filter((card) => card.actions.length > 0 && !hidden.has(card.id));
    // First: the card the box answers, a card's next version, or a card that just arrived.
    const first =
      open.find((card) => card.id === replyToId) ??
      open.find((card) => card.id === revisions.pinned) ??
      open.find((card) => card.id === state.arrived);
    return first ? [first, ...open.filter((card) => card !== first)] : open;
  }, [cards, state.arrived, away, replyToId, revisions.pinned]);

  // A linked card that left the stack (dismissed, resolved by someone else) loses the link; the
  // text box keeps its text.
  const replyTo = waiting.find((card) => card.id === replyToId) ?? null;
  useEffect(() => {
    if (replyToId && cards !== null && !replyTo) setReplyToId(null);
  }, [replyToId, cards, replyTo]);
  // The link belongs to the page it was made on: another page starts without one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the page's address is the trigger.
  useEffect(() => setReplyToId(null), [pathname]);

  const leavingNow = useRef(leaving);
  leavingNow.current = leaving;
  const minimized = useCallback(() => {
    const path = leavingNow.current;
    if (!path) return;
    setLeaving(null);
    dispatch({
      type: "sent",
      how: "background",
      threadId: path.card.threadId,
      cardId: path.card.id,
      question: path.text,
    });
  }, []);

  const sendReply = useCallback(
    async (text: string, source: Element | null) => {
      if (!replyTo) return false;
      setSending(true);
      setError(null);
      if (cardVersions) {
        // The card stays where it is and shimmers while the agent makes its next version.
        const revised = await revisions.revise(replyTo, text);
        setSending(false);
        if (!revised.ok) {
          setError(revised.error);
          return false;
        }
        setReplyToId(null);
        return true;
      }
      const sent = await sendAgentMessageAction({
        projectId,
        threadId: replyTo.threadId,
        text,
        // The request itself failed (offline): the link, the text and the card stay.
      }).catch(() => ({ ok: false as const, error: REQUEST_FAILED }));
      setSending(false);
      if (!sent.ok) {
        setError(sent.error);
        return false;
      }
      setReplyToId(null);
      // The card goes to the pill; then the pill shows the work. A card that is not on the
      // screen goes at once.
      const path: CardMinimizePath | null = source
        ? {
            card: replyTo,
            text,
            cardBox: source.getBoundingClientRect(),
            compact: isCompact(source),
            spot: workSpot(replyTo.threadId),
            back: false,
          }
        : null;
      // A card that still becomes its mini card is one now: one copy at a time, no work lost.
      minimized();
      if (path) setLeaving(path);
      else {
        dispatch({
          type: "sent",
          how: "background",
          threadId: replyTo.threadId,
          cardId: replyTo.id,
          question: text,
        });
      }
      return true;
    },
    [projectId, replyTo, minimized, cardVersions, revisions.revise],
  );

  // One item per thread at work; a reply shows the card it answered last.
  const work = useMemo<WorkItem[]>(
    () =>
      state.asks.map((ask) => ({
        threadId: ask.threadId,
        card: (cards ?? []).findLast((card) => ask.cardIds?.includes(card.id)) ?? null,
        text: ask.question,
        status: ask.status,
      })),
    [state.asks, cards],
  );

  const value = useMemo<AgentAsks>(
    () => ({
      projectId,
      viewerId: userId,
      state,
      dispatch,
      waiting,
      loaded: cards !== null,
      sending,
      error,
      ask,
      session: session && session.threadId === shownId ? session : null,
      decide,
      act,
      dismiss,
      away,
      dismissErrors: dismissal.errors,
      replyTo,
      linkReply,
      unlinkReply,
      sendReply,
      minimizing: leaving !== null,
      work,
      overviewWorkArea,
      setOverviewWorkArea,
      overviewComposer,
      setOverviewComposer,
      setOverviewSetup,
      overviewSetup,
      refresh: loadCards,
      cardVersions,
      revisions,
      // The card the box answers, a card's next version or one that just arrived comes first.
      pileFront: replyToId ?? revisions.pinned ?? state.arrived ?? pileFront,
      setPileFront,
    }),
    [
      projectId,
      userId,
      state,
      waiting,
      cards,
      sending,
      error,
      ask,
      session,
      shownId,
      decide,
      act,
      dismiss,
      away,
      dismissal.errors,
      replyTo,
      linkReply,
      unlinkReply,
      sendReply,
      leaving,
      work,
      overviewWorkArea,
      overviewComposer,
      overviewSetup,
      loadCards,
      cardVersions,
      revisions,
      pileFront,
      replyToId,
    ],
  );
  useLayoutEffect(() => onValue(value), [value, onValue]);
  useLayoutEffect(() => () => onValue(null), [onValue]);
  return (
    <>
      {leaving ? (
        <AgentCardMinimize key={leaving.card.id} path={leaving} onDone={minimized} />
      ) : null}
      {comeback ? (
        <AgentCardMinimize
          key={`back-${comeback.card.id}`}
          path={comeback}
          onDone={() => setComeback(null)}
        />
      ) : null}
    </>
  );
}

/** Run `tick` every `ms` while the tab shows, and once when it shows again. */
function whileVisible(tick: () => void, ms: number): () => void {
  const timer = window.setInterval(() => {
    if (document.visibilityState === "visible") tick();
  }, ms);
  const onVisible = () => {
    if (document.visibilityState === "visible") tick();
  };
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

/**
 * The member's Hide lasts: kept in this browser for the member, on every project (`tuckedKey`).
 * Read after mount and before the first paint, so the server's draw matches and the pill never
 * shows for a moment; written when it changes. Storage that fails keeps it for the page only.
 */
function useTuckedPreference(key: string | null, tucked: boolean, dispatch: Dispatch<WidgetEvent>) {
  useLayoutEffect(() => {
    if (key && readStoredFlag(key)) dispatch({ type: "tuck" });
  }, [key, dispatch]);
  const was = useRef<boolean | null>(null);
  useEffect(() => {
    const before = was.current;
    was.current = tucked;
    if (key && before !== null && before !== tucked) writeStoredFlag(key, tucked);
  }, [key, tucked]);
}
