/**
 * The Agent page's chat as plain data (plan decision agent-ui-quiet). The agent's messages
 * between two messages of people make one turn: its tool calls fold into one group (a count, the
 * failed ones marked, one line per call) and its answer follows. The words the agent wrote before
 * a later tool call ("Let me look at the traces") are narration: they fold with the tools. The
 * answer is the text after the last call; a turn that ends on a call keeps its last words as the
 * answer. Acknowledgements are not shown.
 */

/** A tool call as a message holds it (the agents' `ToolCallPart`; `lib/agents` is a higher layer). */
type ToolCallPart = {
  type: "tool";
  toolCallId: string;
  name: string;
  args: Record<string, unknown>;
  risk?: "read" | "propose" | "act";
  status: "ok" | "error" | "refused";
  summary?: string;
};

type MessagePart = ToolCallPart | { type: "text"; text: string } | { type: string };

type ChatMessage = { id: string; author: string; parts: readonly MessagePart[]; createdAt: string };

export type ToolLine = {
  id: string;
  /** What the call did, in one word. */
  verb: string;
  name: string;
  /** The first argument, short. */
  arg: string | null;
  failed: boolean;
  /** What the call was asked, for its open detail (secrets are never stored in a part). */
  args: Record<string, unknown>;
  outcome: ToolCallPart["status"];
  /** A short line about the result, when the run wrote one. */
  summary: string | null;
};

export type ChatItem<M extends ChatMessage = ChatMessage> =
  | { type: "message"; message: M }
  | {
      type: "turn";
      id: string;
      at: string;
      tools: { count: number; errors: number; calls: ToolLine[] } | null;
      /** The narration between the tool calls, folded with them. */
      notes: string[];
      text: string;
    };

const ARG_LENGTH = 40;

export function chatItems<M extends ChatMessage>(messages: readonly M[]): ChatItem<M>[] {
  const items: ChatItem<M>[] = [];
  let turn: {
    id: string;
    at: string;
    calls: ToolLine[];
    notes: string[];
    pending: string[];
  } | null = null;
  const close = () => {
    if (!turn) return;
    const errors = turn.calls.filter((call) => call.failed).length;
    // A turn that ends on a call: its last words are the answer, not narration.
    const endsOnCall = turn.pending.length === 0 && turn.notes.length > 0;
    const notes = endsOnCall ? turn.notes.slice(0, -1) : turn.notes;
    const answer = endsOnCall ? turn.notes.slice(-1) : turn.pending;
    items.push({
      type: "turn",
      id: turn.id,
      at: turn.at,
      tools: turn.calls.length ? { count: turn.calls.length, errors, calls: turn.calls } : null,
      notes,
      text: answer.join("\n\n"),
    });
    turn = null;
  };
  for (const message of messages) {
    if (message.author !== "agent") {
      close();
      items.push({ type: "message", message });
      continue;
    }
    if (message.parts.some((part) => part.type === "ack")) continue;
    turn ??= { id: message.id, at: message.createdAt, calls: [], notes: [], pending: [] };
    for (const part of message.parts) {
      if (isTool(part)) {
        turn.calls.push(toolLine(part));
        turn.notes.push(...turn.pending);
        turn.pending = [];
      } else if (isText(part) && part.text.trim()) turn.pending.push(part.text.trim());
    }
  }
  close();
  return items;
}

/** How long the run has worked, for the Thinking row. */
export function elapsedLabel(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/**
 * The thread list's order: the threads of the member's waiting cards first, then those the agent
 * works on, then the rest; each by last activity.
 */
export function orderThreads<T extends { id: string; lastMessageAt: string; open: boolean }>(
  threads: readonly T[],
  cardThreadIds: ReadonlySet<string>,
): T[] {
  const rank = (thread: T) => (cardThreadIds.has(thread.id) ? 0 : thread.open ? 1 : 2);
  return [...threads].sort(
    (a, b) => rank(a) - rank(b) || b.lastMessageAt.localeCompare(a.lastMessageAt),
  );
}

function isTool(part: MessagePart): part is ToolCallPart {
  return part.type === "tool";
}

function isText(part: MessagePart): part is { type: "text"; text: string } {
  return part.type === "text" && "text" in part;
}

function toolLine(part: ToolCallPart): ToolLine {
  const first = Object.values(part.args)[0];
  const arg =
    first === undefined
      ? null
      : (typeof first === "string" ? first : JSON.stringify(first)).slice(0, ARG_LENGTH);
  return {
    id: part.toolCallId,
    verb: verbOf(part),
    name: part.name,
    arg,
    failed: part.status !== "ok",
    args: part.args,
    outcome: part.status,
    summary: part.summary ?? null,
  };
}

function verbOf(part: ToolCallPart): string {
  if (part.name === "search_capabilities") return "Searched";
  switch (part.risk) {
    case "act":
      return "Ran";
    case "propose":
      return "Proposed";
    case "read":
      return "Read";
    default:
      return "Called";
  }
}

/**
 * The approvals to show under a conversation: those that wait, and those asked since the member's
 * last message, so a decision stays where it was asked until the next request.
 */
export function currentApprovals<A extends { status: string; createdAt: string }>(
  approvals: readonly A[],
  messages: readonly { author: string; createdAt: string }[],
): A[] {
  const since = messages.findLast((message) => message.author === "human")?.createdAt ?? "";
  return approvals.filter(
    (approval) => approval.status === "pending" || approval.createdAt >= since,
  );
}
