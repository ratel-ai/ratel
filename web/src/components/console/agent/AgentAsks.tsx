"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  type Dispatch,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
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
} from "@/app/(console)/project/[projectId]/agent/actions";
import {
  actOnAgentCardAction,
  listAgentCardsAction,
} from "@/app/(console)/project/[projectId]/agent/card-actions";
import type { ApprovalDto, MessageDto } from "@/lib/agents/threads/dto";
import {
  askStatus,
  CLOSED,
  type WidgetEvent,
  type WidgetState,
  widgetReducer,
} from "@/lib/views/agent-widget/machine";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import type { CardActInput, CardActResult } from "./NeedsYouCards";
import { useAgentPageContext, usePageCommandRunner } from "./PageContext";

/** The rhythm of the shell's other reads (the analysis freshness): the waiting cards. */
const CARDS_POLL_MS = 30_000;
/** While a question works: its status line and its end. */
const ASK_POLL_MS = 3_000;
/** The interactive thread, while it works or its small chat shows: the member watches it. */
const SESSION_POLL_MS = 1_500;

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
  act(cardId: string, input: CardActInput): Promise<CardActResult>;
  /** The Overview's composer is on screen (the pill hides); null on any other page. */
  overviewComposer: boolean | null;
  setOverviewComposer(onScreen: boolean | null): void;
};

const Context = createContext<AgentAsks | null>(null);

/** The agent asks of the open project, if the `agents` flag shows the agent here. */
export function useAgentAsks(): AgentAsks | null {
  return useContext(Context);
}

/**
 * One state for every surface of the project agent on a page (plan decision floating-agent): the
 * waiting cards, the questions that work in the background and the widget's view. The floating
 * pill and the Overview's panel share it, so a question asked in one shows its work in the other.
 * It reads the cards at the shell's rhythm and the running questions every 3 seconds, both only
 * while the tab shows.
 */
export function AgentAsksProvider({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const pageContext = useAgentPageContext();
  const [state, dispatch] = useReducer(widgetReducer, CLOSED);
  const [session, setSession] = useState<SessionThread | null>(null);
  const [cards, setCards] = useState<NeedsYouCard[] | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overviewComposer, setOverviewComposer] = useState<boolean | null>(null);
  const composerOnScreen = useRef(overviewComposer);
  composerOnScreen.current = overviewComposer;

  const loadCards = useCallback(async () => {
    const listed = await listAgentCardsAction({ projectId });
    if (listed.ok) setCards(listed.cards);
    return listed.ok ? listed.cards : [];
  }, [projectId]);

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

  // Each running question: its latest step, and its private card once it ends.
  const running = state.asks.map((ask) => ask.threadId).join(",");
  useEffect(() => {
    if (!running) return;
    const check = async () => {
      for (const threadId of running.split(",")) {
        const read = await readAgentThreadAction({ projectId, threadId });
        if (!read.ok) continue;
        if (read.thread.open) {
          dispatch({ type: "status", threadId, status: askStatus(read.messages) });
          continue;
        }
        const listed = await loadCards();
        const card = listed.find((candidate) => candidate.threadId === threadId);
        dispatch({
          type: "finished",
          threadId,
          cardId: card?.id ?? null,
          inPlace: composerOnScreen.current === true,
        });
      }
    };
    return whileVisible(() => void check(), ASK_POLL_MS);
  }, [running, projectId, loadCards]);

  // The interactive session: its thread while it works or its chat shows, and the agent's page
  // commands run on this page while it works.
  const sessionId = state.session?.threadId ?? null;
  const sessionWorking = state.session?.working === true;
  const watching = sessionWorking || state.view === "chat";
  const readSession = useCallback(async () => {
    if (!sessionId) return;
    const read = await readAgentThreadAction({ projectId, threadId: sessionId });
    if (!read.ok) return;
    setSession({
      threadId: sessionId,
      messages: read.messages,
      approvals: read.approvals,
      open: read.thread.open,
      failure: read.thread.lastError,
    });
    dispatch({ type: "session", threadId: sessionId, working: read.thread.open });
  }, [projectId, sessionId]);
  useEffect(() => {
    if (!sessionId || !watching) return;
    void readSession();
    return whileVisible(() => void readSession(), SESSION_POLL_MS);
  }, [sessionId, watching, readSession]);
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
      const followUp = how === "interactive" && state.view === "chat" ? sessionId : null;
      const sent =
        how === "background"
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
      dispatch({ type: "sent", how, threadId: sent.threadId, question: text });
      return true;
    },
    [projectId, pageContext, state.view, sessionId],
  );

  const decide = useCallback(
    async (approvalId: string, decision: "approve" | "deny") => {
      if (!sessionId) return "No session.";
      const input = { projectId, threadId: sessionId, approvalId };
      const decided =
        decision === "approve"
          ? await approveAgentActionAction(input)
          : await denyAgentActionAction(input);
      await readSession();
      // An approved change may be on this page: show it.
      if (decided.ok && decision === "approve") router.refresh();
      return decided.ok ? null : decided.error;
    },
    [projectId, sessionId, readSession, router],
  );

  const act = useCallback(
    async (cardId: string, input: CardActInput) => {
      const result = await actOnAgentCardAction({ projectId, cardId, ...input });
      await loadCards();
      return result;
    },
    [projectId, loadCards],
  );

  const waiting = useMemo(() => {
    const open = (cards ?? []).filter((card) => card.actions.length > 0);
    const arrived = open.find((card) => card.id === state.arrived);
    return arrived ? [arrived, ...open.filter((card) => card !== arrived)] : open;
  }, [cards, state.arrived]);

  const value = useMemo<AgentAsks>(
    () => ({
      projectId,
      state,
      dispatch,
      waiting,
      loaded: cards !== null,
      sending,
      error,
      ask,
      session: session && session.threadId === sessionId ? session : null,
      decide,
      act,
      overviewComposer,
      setOverviewComposer,
    }),
    [
      projectId,
      state,
      waiting,
      cards,
      sending,
      error,
      ask,
      session,
      sessionId,
      decide,
      act,
      overviewComposer,
    ],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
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
