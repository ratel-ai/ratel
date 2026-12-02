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
  askAgentInBackgroundAction,
  listAgentThreadsAction,
  readAgentThreadAction,
  sendAgentMessageAction,
} from "@/app/(console)/project/[projectId]/agent/actions";
import {
  actOnAgentCardAction,
  listAgentCardsAction,
} from "@/app/(console)/project/[projectId]/agent/card-actions";
import { agentHref } from "@/lib/agents/paths";
import {
  askStatus,
  CLOSED,
  type WidgetEvent,
  type WidgetState,
  widgetReducer,
} from "@/lib/views/agent-widget/machine";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import type { CardActInput, CardActResult } from "./NeedsYouCards";

/** The rhythm of the shell's other reads (the analysis freshness): the waiting cards. */
const CARDS_POLL_MS = 30_000;
/** While a question works: its status line and its end. */
const ASK_POLL_MS = 3_000;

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
  /** Enter: a private background ask. Cmd+Enter: a chat in a thread, opened on the Agent page. */
  ask(text: string, how: "background" | "open"): Promise<boolean>;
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
  const [state, dispatch] = useReducer(widgetReducer, CLOSED);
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

  // The cards now, then at the shell's rhythm; the questions still running.
  useEffect(() => {
    void loadCards();
    void listAgentThreadsAction({ projectId, status: "open" }).then((listed) => {
      if (!listed.ok) return;
      const asks = listed.threads
        .filter((thread) => thread.private)
        .map((thread) => ({ threadId: thread.id, question: thread.title, status: null }));
      if (asks.length) dispatch({ type: "resume", asks });
    });
    return whileVisible(() => void loadCards(), CARDS_POLL_MS);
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

  const ask = useCallback(
    async (text: string, how: "background" | "open") => {
      setSending(true);
      setError(null);
      const sent =
        how === "background"
          ? await askAgentInBackgroundAction({ projectId, text })
          : await sendAgentMessageAction({ projectId, text });
      setSending(false);
      if (!sent.ok) {
        setError(sent.error);
        return false;
      }
      dispatch({ type: "sent", how, threadId: sent.threadId, question: text });
      if (how === "open") router.push(agentHref(projectId, sent.threadId));
      return true;
    },
    [projectId, router],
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
      act,
      overviewComposer,
      setOverviewComposer,
    }),
    [projectId, state, waiting, cards, sending, error, ask, act, overviewComposer],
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
