import type { AgentMessage, MessagePart, ThreadSummary } from "./types";

/** A thread as the browser gets it: dates as ISO strings. */
export type ThreadDto = Omit<ThreadSummary, "createdAt" | "lastMessageAt"> & {
  createdAt: string;
  lastMessageAt: string;
};

/** A message as the browser gets it. Human messages taken by a run are marked `seen`. */
export type MessageDto = {
  id: string;
  author: AgentMessage["author"];
  authorId: string | null;
  authorName: string | null;
  parts: MessagePart[];
  createdAt: string;
  seen: boolean;
};

export function threadDto(thread: ThreadSummary): ThreadDto {
  return {
    ...thread,
    createdAt: thread.createdAt.toISOString(),
    lastMessageAt: thread.lastMessageAt.toISOString(),
  };
}

export function messageDto(message: AgentMessage): MessageDto {
  return {
    id: message.id,
    author: message.author,
    authorId: message.authorId,
    authorName: message.authorName,
    parts: message.parts,
    createdAt: message.createdAt.toISOString(),
    seen: message.handledAt !== null,
  };
}
