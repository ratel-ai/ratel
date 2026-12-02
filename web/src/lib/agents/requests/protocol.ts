import type { ThreadStore } from "@/lib/agents/threads/store";
import type { AgentThread, RequestPart } from "@/lib/agents/threads/types";
import { checkGuards, nextHop, RATE_WINDOW_MS } from "./guards";
import type { RequestStore } from "./store";
import { type AgentRequest, actingUserOf, type RequestSender, senderKey } from "./types";

/**
 * The agent-to-agent protocol (spec 3.3, ADR-0016). Every exchange is a row of `agent_requests`
 * and shows in the threads, so there is no hidden side channel:
 *
 * - `ask`: a User Agent asks a Project Agent. The acting user must be a member of the project's
 *   organization, else the request is refused. The question opens a thread in the Project Agent
 *   (author `request`, which starts a run), and the origin thread shows that it was sent. When
 *   that run ends, `completeAsks` posts its answer in the origin thread, which starts the asking
 *   agent's run again with the answer.
 * - `notify`: a Project Agent asks a user's agent to tell its user something. It only delivers a
 *   message on the user's channels, never acts for the user (spec 3.3). The user must be a member
 *   of the project's organization. It waits as `pending` until the user's agent delivers it.
 *
 * Both pass the loop guards first (`guards.ts`): the hop limit on a chain of requests and the
 * rate limit per sending agent. A refusal sends nothing and stores nothing: it is the sender's
 * tool result, in its thread.
 */

export type RequestDeps = {
  requests: RequestStore;
  threads: Pick<ThreadStore, "postMessage" | "appendMessage" | "getThread">;
  /** The organization of a project, or null when there is none. */
  projectOrganization(projectId: string): Promise<string | null>;
  /** Whether a user is a member of an organization. */
  isMember(userId: string, organizationId: string): Promise<boolean>;
  now(): Date;
  /** Start a queued run now where this process runs jobs; the worker takes it otherwise. */
  scheduleRun?(projectId: string): void;
  /**
   * Deliver a `notify` on the user's channels (their Slack DM); true when it was. Absent or
   * false, it stays `pending` for the user's agent.
   */
  deliverNotify?(request: AgentRequest, senderName: string): Promise<boolean>;
};

export type RequestRefusal = {
  isError: true;
  error: "no_access" | "no_member" | "hop_limit" | "rate_limit" | "not_allowed";
  message: string;
};

export type AskResult =
  | { requestId: string; status: "pending"; targetThreadId: string; summary: string }
  | RequestRefusal;

export type NotifyResult =
  | { requestId: string; status: "pending" | "delivered"; summary: string }
  | RequestRefusal;

export const MAX_REQUEST_TEXT = 4_000;

/** Ask the Project Agent of a project, for the sender's acting user. */
export async function askProjectAgent(
  input: { sender: RequestSender; origin: AgentThread; projectId: string; question: string },
  deps: RequestDeps,
): Promise<AskResult> {
  const { sender, origin } = input;
  if (sender.agent !== "user") {
    return refusal("not_allowed", "Only a user's agent asks a project's agent.");
  }
  const organizationId = await deps.projectOrganization(input.projectId);
  if (!organizationId || !sender.organizationIds.includes(organizationId)) {
    return refusal(
      "no_access",
      "Your user cannot access this project, so its agent cannot be asked. Nothing was sent.",
    );
  }
  const guarded = await guard(sender, origin, deps);
  if (!guarded.ok) return guarded.refusal;

  const now = deps.now();
  const request = await deps.requests.create(
    {
      senderAgent: "user",
      senderKey: senderKey(sender),
      targetAgent: "project",
      targetProjectId: input.projectId,
      targetUserId: null,
      organizationId,
      actingUserId: sender.userId,
      intent: "ask",
      text: input.question,
      originThreadId: origin.id,
      hop: guarded.hop,
    },
    now,
  );
  const posted = await deps.threads.postMessage({
    projectId: input.projectId,
    organizationId,
    author: "request",
    authorId: sender.userId,
    authorName: sender.name,
    text: input.question,
    parts: [requestPart(request.id, "received", "ask")],
  });
  await deps.requests.setTargetThread(request.id, posted.threadId);
  await deps.threads.appendMessage({
    threadId: origin.id,
    projectId: origin.projectId,
    author: "agent",
    parts: [
      requestPart(request.id, "sent", "ask"),
      { type: "text", text: `Asked the project's agent: ${input.question}` },
    ],
    runJobId: origin.runJobId,
  });
  if (posted.runJobId) deps.scheduleRun?.(input.projectId);
  return {
    requestId: request.id,
    status: "pending",
    targetThreadId: posted.threadId,
    summary: "Asked the project's agent. Its answer comes to this thread as a new message.",
  };
}

/** Ask a user's agent to tell its user something. It delivers a message, nothing more. */
export async function notifyUser(
  input: { sender: RequestSender; origin: AgentThread; userId: string; text: string },
  deps: RequestDeps,
): Promise<NotifyResult> {
  const { sender, origin } = input;
  if (sender.agent !== "project") {
    return refusal("not_allowed", "Only a project's agent notifies a user through their agent.");
  }
  if (!(await deps.isMember(input.userId, sender.organizationId))) {
    return refusal(
      "no_member",
      "This user is not a member of the project's organization. Nothing was sent.",
    );
  }
  const guarded = await guard(sender, origin, deps);
  if (!guarded.ok) return guarded.refusal;

  const request = await deps.requests.create(
    {
      senderAgent: "project",
      senderKey: senderKey(sender),
      targetAgent: "user",
      targetProjectId: null,
      targetUserId: input.userId,
      organizationId: sender.organizationId,
      actingUserId: actingUserOf(sender),
      intent: "notify",
      text: input.text,
      originThreadId: origin.id,
      hop: guarded.hop,
    },
    deps.now(),
  );
  const delivered =
    (await deps.deliverNotify?.(request, sender.name)) === true &&
    (await deps.requests.complete(request.id, { status: "delivered" }, deps.now()));
  await deps.threads.appendMessage({
    threadId: origin.id,
    projectId: origin.projectId,
    author: "agent",
    parts: [
      requestPart(request.id, "sent", "notify", delivered ? "delivered" : "pending"),
      { type: "text", text: `Asked the user's agent to tell them: ${input.text}` },
    ],
    runJobId: origin.runJobId,
  });
  return delivered
    ? { requestId: request.id, status: "delivered", summary: "Delivered on the user's channels." }
    : {
        requestId: request.id,
        status: "pending",
        summary: "The user's agent delivers it on their channels.",
      };
}

/**
 * The end of a run on a thread that requests opened: each pending `ask` gets the run's answer
 * (or fails, when the run ended without one), and the answer is posted in its origin thread as a
 * `request` message, which starts the asking agent's run.
 */
export async function completeAsks(
  thread: AgentThread,
  outcome: { answer: string | null; error?: string },
  deps: Pick<RequestDeps, "requests" | "threads" | "now" | "scheduleRun">,
): Promise<number> {
  let completed = 0;
  for (const request of await deps.requests.pendingAsks(thread.id)) {
    const answer = outcome.answer?.trim() || null;
    const ended = await deps.requests.complete(
      request.id,
      answer
        ? { status: "answered", answer }
        : { status: "failed", error: outcome.error ?? "The project's agent gave no answer." },
      deps.now(),
    );
    if (!ended) continue;
    completed += 1;
    const origin = await deps.threads.getThread(request.originThreadId);
    if (!origin) continue;
    const posted = await deps.threads.postMessage({
      threadId: origin.id,
      projectId: origin.projectId,
      organizationId: origin.organizationId,
      author: "request",
      authorId: request.actingUserId ?? "agent",
      authorName: "The project's agent",
      text: answer ?? `No answer: ${outcome.error ?? "the project's agent gave no answer."}`,
      parts: [requestPart(request.id, "answer", "ask", answer ? "answered" : "failed")],
    });
    if (posted.runJobId) deps.scheduleRun?.(origin.projectId);
  }
  return completed;
}

async function guard(
  sender: RequestSender,
  origin: AgentThread,
  deps: RequestDeps,
): Promise<{ ok: true; hop: number } | { ok: false; refusal: RequestRefusal }> {
  const hop = nextHop(await deps.requests.inboundHop(origin.id));
  const sentInWindow = await deps.requests.countSentSince(
    senderKey(sender),
    new Date(deps.now().getTime() - RATE_WINDOW_MS),
  );
  const verdict = checkGuards({ hop, sentInWindow });
  return verdict.ok
    ? { ok: true, hop }
    : { ok: false, refusal: refusal(verdict.error, verdict.message) };
}

function requestPart(
  requestId: string,
  direction: RequestPart["direction"],
  intent: RequestPart["intent"],
  status: RequestPart["status"] = "pending",
): RequestPart {
  return { type: "request", requestId, direction, intent, status };
}

function refusal(error: RequestRefusal["error"], message: string): RequestRefusal {
  return { isError: true, error, message };
}
