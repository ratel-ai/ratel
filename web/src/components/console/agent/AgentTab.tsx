"use client";

import { Badge } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { Bot, Lock, MousePointerClick } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  listAgentThreadsAction,
  readAgentThreadAction,
  sendAgentMessageAction,
} from "@/app/(console)/project/[projectId]/agent/actions";
import type { AgentModelNotice } from "@/lib/agents/config";
import type { MessageDto, ThreadDto } from "@/lib/agents/threads/dto";
import { backgroundRead, orUnreachable, UNREACHABLE } from "@/lib/console/background-read";
import { orderThreads } from "@/lib/views/agent-chat/turns";
import { useAgentAsks } from "./AgentAsks";
import { usePublishChatHeading } from "./AgentChatFrame";
import { AgentComposer } from "./AgentComposer";
import { AgentChat } from "./AgentMessage";
import { AgentNoModelNotice } from "./AgentNoModelNotice";

/** The message is on the server, but its thread could not be read: a second send would repeat it. */
const SENT_NOT_READ = "Your message was sent. Reload the page to see the answer.";

/** How often the chat reads the thread while the agent works. */
const POLL_MS = 1_500;

type Opened = { thread: ThreadDto & { traceId: string | null }; messages: MessageDto[] };

/**
 * The Agent page as a triage chat (plan decision agent-ui-quiet): on the left the threads, those
 * of the member's waiting cards first; on the right one centered chat column with the composer at
 * the bottom. The page's frame draws the header row above them (`AgentChatFrame`: New, the
 * thread's title, the links to Routines, Memory and Usage); the chat tells it the title. A new chat is ready at once. While the agent works the chat reads the
 * thread every 1.5 seconds and shows one Thinking row.
 */
export function AgentTab({
  projectId,
  projectName,
  viewerId,
  threads: initialThreads,
  opened: initialOpened,
  cardThreadIds,
  modelNotice = null,
}: {
  projectId: string;
  projectName: string;
  viewerId: string;
  threads: ThreadDto[];
  opened: Opened | null;
  /** The threads of the member's waiting cards: they lead the list. */
  cardThreadIds: readonly string[];
  /** What to set when the deployment has no model for the agent; null when it has one. */
  modelNotice?: AgentModelNotice | null;
}) {
  const [threads, setThreads] = useState(initialThreads);
  const [opened, setOpened] = useState<Opened | null>(initialOpened);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const refreshThreads = useCallback(async () => {
    const listed = await backgroundRead(() => listAgentThreadsAction({ projectId }));
    if (listed?.ok) setThreads(listed.threads);
  }, [projectId]);

  const runEnded = useAgentAsks()?.runEnded;
  // The thread whose run this page saw at work: only its end is news.
  const watched = useRef<string | null>(
    initialOpened?.thread.open ? initialOpened.thread.id : null,
  );

  // False when there is no network: the caller knows if that needs words.
  const openThread = useCallback(
    async (threadId: string): Promise<boolean> => {
      const read = await backgroundRead(() => readAgentThreadAction({ projectId, threadId }));
      if (!read) return false;
      if (!read.ok) {
        setError(read.error);
        return true;
      }
      setOpened({ thread: read.thread, messages: read.messages });
      if (read.thread.open) watched.current = threadId;
      else if (watched.current === threadId) {
        watched.current = null;
        runEnded?.(read.messages);
      }
      setError((current) => (current === SENT_NOT_READ ? null : current));
      setThreads((current) =>
        current.some((thread) => thread.id === read.thread.id)
          ? current.map((thread) => (thread.id === read.thread.id ? read.thread : thread))
          : [read.thread, ...current],
      );
      window.history.replaceState(null, "", `?thread=${threadId}`);
      return true;
    },
    [projectId, runEnded],
  );

  const working = opened?.thread.open ?? false;
  const openedId = opened?.thread.id;
  useEffect(() => {
    if (!working || !openedId) return;
    // While the run works, and only while the page is seen.
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void openThread(openedId);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [working, openedId, openThread]);

  const messageCount = opened?.messages.length ?? 0;
  useEffect(() => {
    if (messageCount > 0) bottom.current?.scrollIntoView({ block: "end" });
  }, [messageCount]);

  const send = async (text: string): Promise<boolean> => {
    if (sending) return false;
    setSending(true);
    setError(null);
    const sent = await orUnreachable(() =>
      sendAgentMessageAction({
        projectId,
        text,
        ...(opened ? { threadId: opened.thread.id } : {}),
      }),
    ).finally(() => setSending(false));
    if (!sent.ok) {
      setError(sent.error);
      return false;
    }
    watched.current = sent.threadId;
    if (!(await openThread(sent.threadId))) {
      setError(SENT_NOT_READ);
      // The reload opens the thread.
      window.history.replaceState(null, "", `?thread=${sent.threadId}`);
    }
    void refreshThreads();
    return true;
  };

  const pickThread = async (threadId: string) => {
    setError(null);
    if (!(await openThread(threadId))) setError(UNREACHABLE);
  };

  const newChat = () => {
    setOpened(null);
    setError(null);
    window.history.replaceState(null, "", window.location.pathname);
  };

  const cards = useMemo(() => new Set(cardThreadIds), [cardThreadIds]);
  const listed = useMemo(() => orderThreads(threads, cards), [threads, cards]);
  usePublishChatHeading(opened ? opened.thread.title : "New chat", newChat);

  return (
    // The lower row of the page's frame (`AgentChatFrame`), which draws the header row.
    <>
      <aside className="flex min-h-0 flex-col border-r border-line" aria-label="Threads">
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {listed.length === 0 ? (
            <li className="px-2 py-6 text-center text-ui text-fg-subtle">No thread yet.</li>
          ) : (
            listed.map((thread) => (
              <li key={thread.id}>
                <button
                  type="button"
                  onClick={() => void pickThread(thread.id)}
                  aria-current={thread.id === openedId ? "true" : undefined}
                  className={cn(
                    "flex w-full flex-col gap-0.5 rounded-md px-2 py-2 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus",
                    thread.id === openedId && "bg-selected",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {thread.open ? (
                      <span
                        className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent-mark motion-reduce:animate-none"
                        role="img"
                        aria-label="The agent works on it"
                      />
                    ) : null}
                    <span className="truncate text-ui text-fg">{thread.title}</span>
                  </span>
                  <span className="flex items-center gap-2 text-xs text-fg-subtle">
                    <time dateTime={thread.lastMessageAt}>{shortTime(thread.lastMessageAt)}</time>
                    {thread.private ? (
                      <Badge>
                        <Lock className="size-3" aria-hidden /> Only you
                      </Badge>
                    ) : null}
                    {thread.mode === "interactive" ? (
                      <Badge>
                        <MousePointerClick className="size-3" aria-hidden /> On a page
                      </Badge>
                    ) : null}
                    {cards.has(thread.id) ? <Badge tone="warning">Card</Badge> : null}
                    {thread.status === "failed" ? <Badge tone="danger">Failed</Badge> : null}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      </aside>
      <section className="flex min-h-0 min-w-0 flex-col" aria-label="Chat">
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
          <div className="mx-auto max-w-3xl">
            {modelNotice ? <AgentNoModelNotice notice={modelNotice} /> : null}
            {opened ? (
              <AgentChat
                messages={opened.messages}
                viewerId={viewerId}
                working={working}
                failure={
                  opened.thread.status === "failed" || opened.thread.status === "stopped"
                    ? opened.thread.lastError
                    : null
                }
              />
            ) : (
              <div className="flex flex-col items-center gap-2 py-16 text-center">
                <Bot className="size-8 text-fg-subtle" aria-hidden />
                <h3 className="text-lg font-semibold text-fg">Ask the project agent</h3>
                <p className="text-ui text-fg-muted">
                  It reads the {projectName} project's traces, cost and quality. Pick a prompt below
                  or ask your own.
                </p>
              </div>
            )}
            <div ref={bottom} />
          </div>
        </div>
        <div className="px-6 pb-4">
          <AgentComposer
            className="mx-auto max-w-3xl"
            onSend={send}
            sending={sending}
            working={working}
            empty={(opened?.messages.length ?? 0) === 0}
            error={error}
          />
        </div>
      </section>
    </>
  );
}

function shortTime(iso: string): string {
  const date = new Date(iso);
  const today = new Date().toDateString() === date.toDateString();
  return today
    ? date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
