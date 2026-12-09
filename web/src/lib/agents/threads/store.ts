import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { agentMessages, agentThreads, agentUsage } from "@/lib/agents/schema";
import { jobs } from "@/lib/jobs/schema";
import type { getDb } from "@/lib/platform/db/client";
import type {
  AgentMessage,
  AgentThread,
  MessageAuthor,
  MessagePart,
  ThreadMode,
  ThreadStatus,
  UsageRecord,
} from "./types";

/**
 * Where threads, messages and usage records live (ADR-0016). A posted message and the end of a run
 * both lock the thread row, so a message is either taken by the run in progress or starts a new
 * run: a second message during a run never starts a second one, and none is left unanswered.
 */

export const AGENT_RUN_JOB = "agent_run";

/**
 * `routineRunId`: the run is one of a routine (`routines/store.ts`). `answerAsCard`: a member's
 * background ask; the run ends with one card for them (`cards/answer.ts`).
 */
export type AgentRunPayload = {
  threadId: string;
  routineRunId?: string;
  answerAsCard?: true;
  /** An ask from the Overview (`overview/`): the cards in view, and the one a reply replaces. */
  overview?: OverviewAsk;
};

export type OverviewAsk = { cards: string[]; replace?: string };

/**
 * The authors whose messages a run takes and answers: a member, a routine's run, and another
 * agent's request or answer.
 */
export const TAKEN_AUTHORS = ["human", "routine", "request"];

export type PostMessageInput = {
  projectId: string;
  organizationId: string;
  /** Absent: a new thread, titled from the message. */
  threadId?: string;
  authorId: string;
  /** The author as the thread shows them: a name, an email, or a key. */
  authorName?: string | null;
  text: string;
  /** `request`: another agent wrote it (`requests/`); a member by default. */
  author?: "human" | "request";
  /** Parts before the text, as a request's `RequestPart`. */
  parts?: MessagePart[];
  /**
   * For a new thread: a User Agent's (`userId`'s), its `projectId` its home. A project's by
   * default. `reachOrganizationId`: the one organization it reaches (a Slack DM's).
   */
  owner?: { agent: "user"; userId: string; reachOrganizationId?: string };
  /** For a new thread: the one member who sees it. The whole project by default. */
  privateTo?: string;
  /** The run this message starts ends with one card for the member (a background ask). */
  answerAsCard?: boolean;
  /** The run this message starts is an Overview ask (`overview/`): it knows these cards. */
  overview?: OverviewAsk;
  /** For a new thread: `interactive` for a member who works with the agent on a page. */
  mode?: ThreadMode;
};

export type PostMessageResult = {
  threadId: string;
  messageId: string;
  /** The `agent_run` job this message started, or null when a run already works on the thread. */
  runJobId: string | null;
};

export type AppendMessageInput = {
  threadId: string;
  projectId: string;
  author: MessageAuthor;
  authorId?: string | null;
  parts: MessagePart[];
  runJobId: string | null;
};

export type RunOutcome = { status: Exclude<ThreadStatus, "running">; error?: string };

export interface ThreadStore {
  postMessage(input: PostMessageInput): Promise<PostMessageResult>;
  getThread(threadId: string): Promise<AgentThread | null>;
  /**
   * The Project Agent's threads of a project that `viewer` sees (the shared ones and their own
   * private ones), the newest message first.
   */
  listThreads(projectId: string, limit: number, viewer: string): Promise<AgentThread[]>;
  /** A user's User Agent threads, the newest message first. */
  listUserThreads(userId: string, limit: number): Promise<AgentThread[]>;
  listMessages(threadId: string): Promise<AgentMessage[]>;
  /** Take the human and routine messages that no run took yet, oldest first, for this run. */
  takeNewMessages(threadId: string, runJobId: string): Promise<AgentMessage[]>;
  appendMessage(input: AppendMessageInput): Promise<AgentMessage>;
  heartbeat(threadId: string): Promise<void>;
  setTraceId(threadId: string, traceId: string): Promise<void>;
  /**
   * End the run. An `idle` end is refused (false) while a human message waits that no run took:
   * the run then takes it and goes on. `failed` and `stopped` always end.
   */
  finishRun(threadId: string, runJobId: string, outcome: RunOutcome): Promise<boolean>;
  recordUsage(record: UsageRecord): Promise<void>;
  /** Running threads with a heartbeat since `since`: their jobs are alive. */
  liveRunJobIds(since: Date): Promise<string[]>;
}

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const TITLE_LENGTH = 80;
/** Job states in which a run still works or will. */
const PENDING_JOB = ["queued", "running"];

export function createDrizzleThreadStore(db: Db): ThreadStore {
  return {
    postMessage: (input) => db.transaction((tx) => postMessage(tx, input)),

    async getThread(threadId) {
      const [row] = await db
        .select({ thread: agentThreads, jobStatus: jobs.status })
        .from(agentThreads)
        .leftJoin(jobs, eq(jobs.id, agentThreads.runJobId))
        .where(eq(agentThreads.id, threadId));
      return row ? withDeadRun(toThread(row.thread), row.jobStatus) : null;
    },

    async listThreads(projectId, limit, viewer) {
      const rows = await db
        .select({ thread: agentThreads, jobStatus: jobs.status })
        .from(agentThreads)
        .leftJoin(jobs, eq(jobs.id, agentThreads.runJobId))
        .where(
          and(
            eq(agentThreads.projectId, projectId),
            eq(agentThreads.agent, "project"),
            or(isNull(agentThreads.privateTo), eq(agentThreads.privateTo, viewer)),
          ),
        )
        .orderBy(desc(agentThreads.lastMessageAt), desc(agentThreads.id))
        .limit(limit);
      return rows.map((row) => withDeadRun(toThread(row.thread), row.jobStatus));
    },

    async listUserThreads(userId, limit) {
      const rows = await db
        .select({ thread: agentThreads, jobStatus: jobs.status })
        .from(agentThreads)
        .leftJoin(jobs, eq(jobs.id, agentThreads.runJobId))
        .where(and(eq(agentThreads.userId, userId), eq(agentThreads.agent, "user")))
        .orderBy(desc(agentThreads.lastMessageAt), desc(agentThreads.id))
        .limit(limit);
      return rows.map((row) => withDeadRun(toThread(row.thread), row.jobStatus));
    },

    async listMessages(threadId) {
      const rows = await db
        .select()
        .from(agentMessages)
        .where(eq(agentMessages.threadId, threadId))
        .orderBy(asc(agentMessages.createdAt), asc(agentMessages.id));
      return rows.map(toMessage);
    },

    async takeNewMessages(threadId, runJobId) {
      const rows = await db
        .update(agentMessages)
        .set({ handledAt: new Date(), runJobId })
        .where(
          and(
            eq(agentMessages.threadId, threadId),
            inArray(agentMessages.author, TAKEN_AUTHORS),
            isNull(agentMessages.handledAt),
          ),
        )
        .returning();
      return rows.map(toMessage).sort(byCreated);
    },

    async appendMessage(input) {
      const now = new Date();
      const [row] = await db
        .insert(agentMessages)
        .values({
          threadId: input.threadId,
          projectId: input.projectId,
          author: input.author,
          authorId: input.authorId ?? null,
          parts: input.parts,
          runJobId: input.runJobId,
          createdAt: now,
        })
        .returning();
      await db
        .update(agentThreads)
        .set({ lastMessageAt: now })
        .where(eq(agentThreads.id, input.threadId));
      return toMessage(row);
    },

    async heartbeat(threadId) {
      await db
        .update(agentThreads)
        .set({ heartbeatAt: new Date() })
        .where(eq(agentThreads.id, threadId));
    },

    async setTraceId(threadId, traceId) {
      await db.update(agentThreads).set({ traceId }).where(eq(agentThreads.id, threadId));
    },

    finishRun: (threadId, runJobId, outcome) =>
      db.transaction(async (tx) => {
        const [thread] = await tx
          .select()
          .from(agentThreads)
          .where(eq(agentThreads.id, threadId))
          .for("update");
        if (!thread || thread.runJobId !== runJobId) return true;
        if (outcome.status === "idle") {
          const [waiting] = await tx
            .select({ id: agentMessages.id })
            .from(agentMessages)
            .where(
              and(
                eq(agentMessages.threadId, threadId),
                inArray(agentMessages.author, TAKEN_AUTHORS),
                isNull(agentMessages.handledAt),
              ),
            )
            .limit(1);
          if (waiting) return false;
        }
        await tx
          .update(agentThreads)
          .set({
            status: outcome.status,
            lastError: outcome.error ?? null,
            heartbeatAt: null,
          })
          .where(eq(agentThreads.id, threadId));
        return true;
      }),

    async recordUsage(record) {
      await db.insert(agentUsage).values(record);
    },

    async liveRunJobIds(since) {
      const rows = await db
        .select({ runJobId: agentThreads.runJobId })
        .from(agentThreads)
        .where(
          and(eq(agentThreads.status, "running"), sql`${agentThreads.heartbeatAt} >= ${since}`),
        );
      return rows.flatMap((row) => (row.runJobId ? [row.runJobId] : []));
    },
  };
}

/**
 * Write the message and start a run unless one works on the thread. A thread whose run died (its
 * job ended while the thread still says `running`) counts as failed, so the message restarts it.
 */
async function postMessage(tx: Tx, input: PostMessageInput): Promise<PostMessageResult> {
  const now = new Date();
  const thread = input.threadId
    ? await lockThread(tx, input.threadId, input.projectId)
    : await createThread(tx, input, now);
  const [message] = await tx
    .insert(agentMessages)
    .values({
      threadId: thread.id,
      projectId: input.projectId,
      author: input.author ?? "human",
      authorId: input.authorId,
      authorName: input.authorName ?? null,
      parts: [...(input.parts ?? []), { type: "text", text: input.text }],
      createdAt: now,
    })
    .returning({ id: agentMessages.id });

  let runJobId: string | null = null;
  if (!(await runWorks(tx, thread))) {
    const [job] = await tx
      .insert(jobs)
      .values({
        projectId: input.projectId,
        kind: AGENT_RUN_JOB,
        status: "queued",
        payload: {
          threadId: thread.id,
          ...(input.answerAsCard ? { answerAsCard: true as const } : {}),
          ...(input.overview ? { overview: input.overview } : {}),
        } satisfies AgentRunPayload,
      })
      .returning({ id: jobs.id });
    runJobId = job.id;
  }
  await tx
    .update(agentThreads)
    .set({
      lastMessageAt: now,
      ...(runJobId ? { status: "running", runJobId, lastError: null, heartbeatAt: now } : {}),
    })
    .where(eq(agentThreads.id, thread.id));
  return { threadId: thread.id, messageId: message.id, runJobId };
}

async function lockThread(tx: Tx, threadId: string, projectId: string) {
  const [thread] = await tx
    .select()
    .from(agentThreads)
    .where(and(eq(agentThreads.id, threadId), eq(agentThreads.projectId, projectId)))
    .for("update");
  if (!thread) throw new ThreadNotFoundError();
  return thread;
}

async function createThread(tx: Tx, input: PostMessageInput, now: Date) {
  const [thread] = await tx
    .insert(agentThreads)
    .values({
      projectId: input.projectId,
      organizationId: input.organizationId,
      ...(input.owner
        ? {
            agent: input.owner.agent,
            userId: input.owner.userId,
            reachOrganizationId: input.owner.reachOrganizationId ?? null,
          }
        : {}),
      privateTo: input.privateTo ?? null,
      mode: input.mode ?? "chat",
      title: threadTitle(input.text),
      createdBy: input.authorId,
      createdAt: now,
      lastMessageAt: now,
    })
    .returning();
  return thread;
}

/** Whether the thread's run is queued or running. */
async function runWorks(
  tx: Tx,
  thread: { status: string; runJobId: string | null },
): Promise<boolean> {
  if (thread.status !== "running" || !thread.runJobId) return false;
  const [job] = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.id, thread.runJobId), inArray(jobs.status, PENDING_JOB)));
  return job !== undefined;
}

export const DIED_RUN_ERROR = "The run stopped before it finished. Send a message to try again.";

/** A thread that says `running` while its job is over: the run died (the reaper failed it). */
export function withDeadRun(thread: AgentThread, jobStatus: string | null): AgentThread {
  if (thread.status !== "running" || (jobStatus !== null && PENDING_JOB.includes(jobStatus))) {
    return thread;
  }
  return { ...thread, status: "failed", lastError: thread.lastError ?? DIED_RUN_ERROR };
}

export class ThreadNotFoundError extends Error {
  constructor() {
    super("No thread found.");
    this.name = "ThreadNotFoundError";
  }
}

/** A thread's title: the first line of its first message, shortened. */
export function threadTitle(text: string): string {
  const line = text.trim().split("\n")[0]?.trim() ?? "";
  if (!line) return "New thread";
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1)}…` : line;
}

function toThread(row: typeof agentThreads.$inferSelect): AgentThread {
  return {
    id: row.id,
    projectId: row.projectId,
    organizationId: row.organizationId,
    agent: row.agent,
    userId: row.userId,
    title: row.title,
    status: row.status as ThreadStatus,
    runJobId: row.runJobId,
    lastError: row.lastError,
    traceId: row.traceId,
    createdBy: row.createdBy,
    privateTo: row.privateTo,
    reachOrganizationId: row.reachOrganizationId,
    mode: row.mode as ThreadMode,
    createdAt: row.createdAt,
    lastMessageAt: row.lastMessageAt,
  };
}

function toMessage(row: typeof agentMessages.$inferSelect): AgentMessage {
  return {
    id: row.id,
    threadId: row.threadId,
    author: row.author as MessageAuthor,
    authorId: row.authorId,
    authorName: row.authorName,
    parts: row.parts as MessagePart[],
    runJobId: row.runJobId,
    handledAt: row.handledAt,
    createdAt: row.createdAt,
  };
}

function byCreated(a: AgentMessage, b: AgentMessage): number {
  return a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
}
