"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Plus } from "lucide-react";
import Link from "next/link";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useConsoleLocation } from "@/components/console/shell/console-location";
import { agentHref } from "@/lib/agents/paths";
import { AGENT_SECTIONS } from "@/lib/agents/sections";

/**
 * What the chat tells the header: the open thread's title, and how to start a new chat; `"none"`
 * where no chat mounts (no database), so the header shows neither.
 */
type ChatHeading = { title: string; newChat: () => void } | "none";

const ChatHeadingContext = createContext<{
  heading: ChatHeading | null;
  publish: (heading: ChatHeading | null) => void;
} | null>(null);

/**
 * The Agent chat's full-height frame, drawn by the page before any read: a grid whose top row is
 * the header (`AgentChatHeader`: the title and New over the thread list, the thread's title and the
 * other sections over the chat) and whose lower row is the body (`AgentTab`, or its skeleton). The
 * thread list and the chat scroll on their own, so the composer stays at the bottom.
 */
export function AgentChatFrame({ children }: { children: ReactNode }) {
  const [heading, publish] = useState<ChatHeading | null>(null);
  const value = useMemo(() => ({ heading, publish }), [heading]);
  return (
    <ChatHeadingContext value={value}>
      <div
        data-page
        className="grid h-[calc(100dvh-var(--support-bar,0px))] min-h-0 grid-cols-[18rem_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)]"
      >
        {children}
      </div>
    </ChatHeadingContext>
  );
}

/**
 * The chat's header row. The title and the sections draw at once; New and the thread's title wait
 * for the chat (`usePublishChatHeading`), with placeholders of their size, and are left out where
 * the body has no chat (`NoChatHeading`).
 */
export function AgentChatHeader() {
  const heading = useContext(ChatHeadingContext)?.heading ?? null;
  const { projectId } = useConsoleLocation();
  const links = AGENT_SECTIONS.filter((section) => section.id !== "chat");
  return (
    <>
      <div className="flex items-center justify-between gap-2 border-r border-line px-4 pt-4 pb-2">
        <h1 className="text-lg font-semibold text-fg">Agent</h1>
        {heading === "none" ? null : heading ? (
          <Button size="sm" onClick={heading.newChat}>
            <Plus className="size-4" aria-hidden />
            New
          </Button>
        ) : (
          <Skeleton className="h-7 w-16" />
        )}
      </div>
      <header className="flex h-12 items-center justify-between gap-4 self-start border-b border-line px-6">
        {heading === "none" ? (
          <span />
        ) : heading ? (
          <h2 className="truncate text-ui font-medium text-fg">{heading.title}</h2>
        ) : (
          <TextPlaceholder className="w-40" />
        )}
        <nav aria-label="Agent sections" className="flex items-center gap-1">
          {links.map((link) =>
            projectId ? (
              <Link
                key={link.id}
                href={`${agentHref(projectId)}/${link.path}`}
                className={buttonVariants({ variant: "ghost", size: "sm" })}
              >
                {link.label}
              </Link>
            ) : (
              <span key={link.id} className={buttonVariants({ variant: "ghost", size: "sm" })}>
                {link.label}
              </span>
            ),
          )}
        </nav>
      </header>
    </>
  );
}

/** The chat tells the frame's header its thread's title and its New action. */
export function usePublishChatHeading(title: string, newChat: () => void) {
  const publish = useContext(ChatHeadingContext)?.publish;
  const latest = useRef(newChat);
  latest.current = newChat;
  const [stableNew] = useState(() => () => latest.current());
  useEffect(() => {
    publish?.({ title, newChat: stableNew });
  }, [publish, title, stableNew]);
  useEffect(() => () => publish?.(null), [publish]);
}

/** Where the body has no chat (no database): the header drops New and the thread's title. */
export function NoChatHeading() {
  const publish = useContext(ChatHeadingContext)?.publish;
  useEffect(() => {
    publish?.("none");
    return () => publish?.(null);
  }, [publish]);
  return null;
}
