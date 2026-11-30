"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Page, PageHeader } from "@ratel/design-system/page-header";
import { SegmentedControl, TabNav } from "@ratel/design-system/tabs";
import { Bot, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  listAgentThreadsAction,
  readAgentThreadAction,
  sendAgentMessageAction,
} from "@/app/(console)/project/[projectId]/agent/actions";
import type { MessageDto, ThreadDto } from "@/lib/agents/threads/dto";
import { AgentMessageView } from "./AgentMessage";

/** How often the chat reads the thread while the agent works. */
const POLL_MS = 1_500;

type Opened = { thread: ThreadDto & { traceId: string | null }; messages: MessageDto[] };
type Filter = "all" | "open" | "closed";

const FILTERS: readonly { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
];

const STATUS_TONE = {
  running: "info",
  idle: "neutral",
  failed: "danger",
  stopped: "warning",
} as const;

const STATUS_LABEL = { running: "Working", idle: "Answered", failed: "Failed", stopped: "Stopped" };

/**
 * The Agent tab: a chat with the project's agent beside its threads, open and closed. A new chat
 * is ready at once; picking a thread is never required. While the agent works the chat reads the
 * thread every 1.5 seconds, so new parts show within about two.
 */
export function AgentTab({
  projectId,
  projectName,
  viewerId,
  sections,
  threads: initialThreads,
  opened: initialOpened,
}: {
  projectId: string;
  projectName: string;
  viewerId: string;
  sections: readonly { id: string; label: string; href: string; exact: boolean }[];
  threads: ThreadDto[];
  opened: Opened | null;
}) {
  const [threads, setThreads] = useState(initialThreads);
  const [opened, setOpened] = useState<Opened | null>(initialOpened);
  const [filter, setFilter] = useState<Filter>("all");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const refreshThreads = useCallback(async () => {
    const listed = await listAgentThreadsAction({ projectId });
    if (listed.ok) setThreads(listed.threads);
  }, [projectId]);

  const openThread = useCallback(
    async (threadId: string) => {
      const read = await readAgentThreadAction({ projectId, threadId });
      if (!read.ok) {
        setError(read.error);
        return;
      }
      setOpened({ thread: read.thread, messages: read.messages });
      setThreads((current) =>
        current.some((thread) => thread.id === read.thread.id)
          ? current.map((thread) => (thread.id === read.thread.id ? read.thread : thread))
          : [read.thread, ...current],
      );
      window.history.replaceState(null, "", `?thread=${threadId}`);
    },
    [projectId],
  );

  const working = opened?.thread.open ?? false;
  const openedId = opened?.thread.id;
  useEffect(() => {
    if (!working || !openedId) return;
    const timer = window.setInterval(() => void openThread(openedId), POLL_MS);
    return () => window.clearInterval(timer);
  }, [working, openedId, openThread]);

  const messageCount = opened?.messages.length ?? 0;
  useEffect(() => {
    if (messageCount > 0) bottom.current?.scrollIntoView({ block: "end" });
  }, [messageCount]);

  const send = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    const sent = await sendAgentMessageAction({
      projectId,
      text,
      ...(opened ? { threadId: opened.thread.id } : {}),
    });
    setSending(false);
    if (!sent.ok) {
      setError(sent.error);
      return;
    }
    setDraft("");
    await openThread(sent.threadId);
    void refreshThreads();
  };

  const newChat = () => {
    setOpened(null);
    setError(null);
    window.history.replaceState(null, "", window.location.pathname);
  };

  const shown = useMemo(
    () => threads.filter((thread) => filter === "all" || thread.open === (filter === "open")),
    [threads, filter],
  );

  return (
    <Page className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="Agent"
        description={`The ${projectName} project's agent answers with the project's data.`}
        tabs={<TabNav label="Agent sections" tabs={sections} />}
      />
      <div className="flex min-h-0 flex-1 border-t border-line">
        <aside className="flex w-72 shrink-0 flex-col border-r border-line" aria-label="Threads">
          <div className="flex items-center justify-between gap-2 px-3 py-2">
            <SegmentedControl
              label="Thread state"
              options={FILTERS}
              value={filter}
              onValueChange={setFilter}
            />
            <Button size="sm" variant="ghost" onClick={newChat} aria-label="New chat">
              <Plus className="size-4" aria-hidden />
              New
            </Button>
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {shown.length === 0 ? (
              <li className="px-2 py-6 text-center text-ui text-fg-subtle">No thread yet.</li>
            ) : (
              shown.map((thread) => (
                <li key={thread.id}>
                  <button
                    type="button"
                    onClick={() => void openThread(thread.id)}
                    aria-current={thread.id === openedId ? "true" : undefined}
                    className={cn(
                      "flex w-full flex-col gap-1 rounded-md px-2 py-2 text-left hover:bg-hover",
                      thread.id === openedId && "bg-selected",
                    )}
                  >
                    <span className="truncate text-ui text-fg">{thread.title}</span>
                    <span className="flex items-center gap-2 text-xs text-fg-subtle">
                      <Badge tone={STATUS_TONE[thread.status]}>{STATUS_LABEL[thread.status]}</Badge>
                      <time dateTime={thread.lastMessageAt}>
                        {new Date(thread.lastMessageAt).toLocaleString()}
                      </time>
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
        </aside>
        <section className="flex min-w-0 flex-1 flex-col" aria-label="Chat">
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
            {opened ? (
              <ol className="mx-auto flex max-w-3xl flex-col gap-4">
                {opened.messages.map((message) => (
                  <AgentMessageView key={message.id} message={message} viewerId={viewerId} />
                ))}
                {working ? (
                  <li className="flex items-center gap-2 text-ui text-fg-subtle" aria-live="polite">
                    <Bot className="size-4 animate-pulse" aria-hidden />
                    The agent is working…
                  </li>
                ) : null}
                {opened.thread.status === "failed" || opened.thread.status === "stopped" ? (
                  <li className="text-ui text-warning">{opened.thread.lastError}</li>
                ) : null}
                <div ref={bottom} />
              </ol>
            ) : (
              <div className="mx-auto flex max-w-xl flex-col items-center gap-2 py-16 text-center">
                <Bot className="size-8 text-fg-subtle" aria-hidden />
                <h2 className="text-lg font-semibold text-fg">Ask the project agent</h2>
                <p className="text-ui text-fg-muted">
                  It reads this project's traces, cost and quality. Try “Which traces failed today?”
                </p>
              </div>
            )}
          </div>
          <form
            className="border-t border-line px-6 py-3"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <div className="mx-auto flex max-w-3xl items-end gap-2">
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void send();
                  }
                }}
                rows={2}
                placeholder={working ? "Add to the work in progress…" : "Message the agent…"}
                aria-label="Message"
                className="min-h-10 flex-1 resize-none rounded-md border border-line bg-raised px-3 py-2 text-ui text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus"
              />
              <Button type="submit" variant="primary" loading={sending} disabled={!draft.trim()}>
                Send
              </Button>
            </div>
            {error ? <p className="mx-auto mt-2 max-w-3xl text-ui text-danger">{error}</p> : null}
          </form>
        </section>
      </div>
    </Page>
  );
}
