import { randomUUID } from "node:crypto";
import type { AgentApproval, ApprovalStore } from "./approvals";
import {
  type AppendMessageInput,
  type PostMessageInput,
  type RunOutcome,
  TAKEN_AUTHORS,
  ThreadNotFoundError,
  type ThreadStore,
  threadTitle,
} from "./store";
import type { AgentMessage, AgentThread, UsageRecord } from "./types";

/**
 * A `ThreadStore` in memory, with the Postgres store's rules: a message starts a run only when no
 * run works on the thread, and an `idle` end is refused while a message waits. `jobs` holds the
 * runs it started; a test ends one with `endJob`.
 */
export function createMemoryThreadStore(now: () => Date = () => new Date()) {
  const threads = new Map<string, AgentThread & { heartbeatAt: Date | null }>();
  const messages: AgentMessage[] = [];
  const usage: UsageRecord[] = [];
  const jobs = new Map<
    string,
    { threadId: string; status: "queued" | "running" | "done" | "error" }
  >();
  let clock = 0;
  const stamp = () => new Date(now().getTime() + clock++);

  const waiting = (threadId: string) =>
    messages.filter(
      (m) => m.threadId === threadId && TAKEN_AUTHORS.includes(m.author) && !m.handledAt,
    );

  const list = async (keep: (thread: AgentThread) => boolean, limit: number) => {
    const listed = [...threads.values()]
      .filter(keep)
      .sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime())
      .slice(0, limit);
    const read = await Promise.all(listed.map((t) => store.getThread(t.id)));
    return read.flatMap((t) => (t ? [t] : []));
  };

  const store: ThreadStore = {
    async postMessage(input: PostMessageInput) {
      const at = stamp();
      let thread = input.threadId ? threads.get(input.threadId) : undefined;
      if (input.threadId && (!thread || thread.projectId !== input.projectId)) {
        throw new ThreadNotFoundError();
      }
      if (!thread) {
        thread = {
          id: randomUUID(),
          projectId: input.projectId,
          organizationId: input.organizationId,
          agent: input.owner?.agent ?? "project",
          userId: input.owner?.userId ?? null,
          title: threadTitle(input.text),
          status: "idle",
          runJobId: null,
          lastError: null,
          traceId: null,
          createdBy: input.authorId,
          privateTo: input.privateTo ?? null,
          reachOrganizationId: input.owner?.reachOrganizationId ?? null,
          mode: input.mode ?? "chat",
          createdAt: at,
          lastMessageAt: at,
          heartbeatAt: null,
        };
        threads.set(thread.id, thread);
      }
      const message: AgentMessage = {
        id: randomUUID(),
        threadId: thread.id,
        author: input.author ?? "human",
        authorId: input.authorId,
        authorName: input.authorName ?? null,
        parts: [...(input.parts ?? []), { type: "text", text: input.text }],
        runJobId: null,
        handledAt: null,
        createdAt: at,
      };
      messages.push(message);
      thread.lastMessageAt = at;
      const job = thread.runJobId ? jobs.get(thread.runJobId) : undefined;
      const works =
        thread.status === "running" && (job?.status === "queued" || job?.status === "running");
      let runJobId: string | null = null;
      if (!works) {
        runJobId = randomUUID();
        jobs.set(runJobId, { threadId: thread.id, status: "queued" });
        Object.assign(thread, { status: "running", runJobId, lastError: null, heartbeatAt: at });
      }
      return { threadId: thread.id, messageId: message.id, runJobId };
    },

    async getThread(threadId) {
      const thread = threads.get(threadId);
      if (!thread) return null;
      const { heartbeatAt: _heartbeat, ...rest } = thread;
      const job = thread.runJobId ? jobs.get(thread.runJobId) : undefined;
      if (thread.status === "running" && job && (job.status === "done" || job.status === "error")) {
        return {
          ...rest,
          status: "failed",
          lastError:
            rest.lastError ?? "The run stopped before it finished. Send a message to try again.",
        };
      }
      return { ...rest };
    },

    listThreads: (projectId, limit, viewer) =>
      list(
        (t) =>
          t.projectId === projectId &&
          t.agent === "project" &&
          (t.privateTo === null || t.privateTo === viewer),
        limit,
      ),

    listUserThreads: (userId, limit) =>
      list((t) => t.userId === userId && t.agent === "user", limit),

    async listMessages(threadId) {
      return messages.filter((m) => m.threadId === threadId).map((m) => ({ ...m }));
    },

    async takeNewMessages(threadId, runJobId) {
      const taken = waiting(threadId);
      const at = stamp();
      for (const m of taken) Object.assign(m, { handledAt: at, runJobId });
      return taken.map((m) => ({ ...m }));
    },

    async appendMessage(input: AppendMessageInput) {
      const at = stamp();
      const message: AgentMessage = {
        id: randomUUID(),
        threadId: input.threadId,
        author: input.author,
        authorId: input.authorId ?? null,
        authorName: null,
        parts: input.parts,
        runJobId: input.runJobId,
        handledAt: null,
        createdAt: at,
      };
      messages.push(message);
      const thread = threads.get(input.threadId);
      if (thread) thread.lastMessageAt = at;
      return { ...message };
    },

    async heartbeat(threadId) {
      const thread = threads.get(threadId);
      if (thread) thread.heartbeatAt = stamp();
    },

    async setTraceId(threadId, traceId) {
      const thread = threads.get(threadId);
      if (thread) thread.traceId = traceId;
    },

    async finishRun(threadId, runJobId, outcome: RunOutcome) {
      const thread = threads.get(threadId);
      if (!thread || thread.runJobId !== runJobId) return true;
      if (outcome.status === "idle" && waiting(threadId).length > 0) return false;
      Object.assign(thread, {
        status: outcome.status,
        lastError: outcome.error ?? null,
        heartbeatAt: null,
      });
      return true;
    },

    async recordUsage(record) {
      usage.push(record);
    },

    async liveRunJobIds(since) {
      return [...threads.values()].flatMap((t) =>
        t.status === "running" && t.runJobId && t.heartbeatAt && t.heartbeatAt >= since
          ? [t.runJobId]
          : [],
      );
    },
  };

  return {
    store,
    usage,
    messages,
    jobs,
    /** The job runner's half: a job that ran to its end, or died. */
    endJob(runJobId: string, status: "done" | "error") {
      const job = jobs.get(runJobId);
      if (job) job.status = status;
    },
    startJob(runJobId: string) {
      const job = jobs.get(runJobId);
      if (job) job.status = "running";
    },
  };
}

/** An `ApprovalStore` in memory, with the Postgres store's rule: the first claim wins. */
export function createMemoryApprovalStore(now: () => Date = () => new Date()): ApprovalStore & {
  rows: AgentApproval[];
} {
  const rows: AgentApproval[] = [];
  const find = (id: string) => rows.find((row) => row.id === id) ?? null;
  return {
    rows,
    async create(input) {
      const row: AgentApproval = {
        ...input,
        id: randomUUID(),
        status: "pending",
        decidedBy: null,
        decidedName: null,
        decidedAt: null,
        result: null,
        error: null,
        createdAt: now(),
      };
      rows.push(row);
      return { ...row };
    },
    async get(id) {
      const row = find(id);
      return row ? { ...row } : null;
    },
    async listForThread(threadId) {
      return rows.filter((row) => row.threadId === threadId).map((row) => ({ ...row }));
    },
    async claim(id, to, by) {
      const row = find(id);
      if (!row || row.status !== "pending") return null;
      Object.assign(row, {
        status: to,
        ...(by ? { decidedBy: by.id, decidedName: by.name, decidedAt: by.at } : {}),
      });
      return { ...row };
    },
    async finish(id, outcome) {
      const row = find(id);
      if (!row || row.status !== "applying") throw new Error("The approval is not being applied.");
      Object.assign(
        row,
        outcome.ok
          ? { status: "approved", result: outcome.result }
          : { status: "failed", error: outcome.error },
      );
      return { ...row };
    },
    async failStale(id, error) {
      const row = find(id);
      if (!row || row.status !== "applying") return null;
      Object.assign(row, { status: "failed", error });
      return { ...row };
    },
    async expireRun(threadId, runJobId) {
      const pending = rows.filter(
        (row) => row.threadId === threadId && row.runJobId === runJobId && row.status === "pending",
      );
      for (const row of pending) row.status = "expired";
      return pending.length;
    },
  };
}
