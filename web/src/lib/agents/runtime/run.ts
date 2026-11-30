import { INVOKE_TOOL_ID, SEARCH_CAPABILITIES_ID } from "@ratel-ai/sdk";
import type { ModelMessage } from "ai";
import type { AgentRunPayload, ThreadStore } from "@/lib/agents/threads/store";
import {
  type AgentMessage,
  type AgentThread,
  type MessagePart,
  messageText,
  type ToolCallPart,
} from "@/lib/agents/threads/types";
import type { AgentToolset } from "@/lib/agents/tools/toolset";
import type { AgentModel, SteerDecision, StepResult, StepUsage } from "./model";
import { projectAgentSystemPrompt } from "./prompt";

/**
 * One agent run (ADR-0014): the `agent_run` job of a thread. It takes the thread's new messages
 * and answers them step by step. Between two model steps it reads the messages that arrived
 * meanwhile, acknowledges each one at once, and then steers (the message joins the work in
 * progress now) or queues it (it is answered after the current answer). Each model call writes one
 * usage record. Before each call the run checks its budget and asks `beforeModelCall` (the
 * edition's limits); either can stop it with a clear message in the thread. A run that throws
 * leaves the thread failed; a new message restarts it.
 */

export type RunJob = { id: string; projectId: string; payload: unknown };

export type ModelCallGate = (call: {
  organizationId: string;
  userId: string | null;
}) => Promise<{ allowed: true } | { allowed: false; message: string }>;

export type RunDeps = {
  store: ThreadStore;
  model: AgentModel;
  toolset(thread: AgentThread): Promise<AgentToolset>;
  models: { cheap: string; strong: string };
  budgetUsd: number;
  maxSteps: number;
  /** What a call's usage costs, in USD. */
  price(model: string, usage: StepUsage): number;
  /** Wraps each model call (the `model_call` line and span); identity in tests. */
  track<T extends { usage: StepUsage }>(model: string, call: () => Promise<T>): Promise<T>;
  /** The trace id of this run's `invoke_agent` span, once a model call made it. */
  traceId(): string | undefined;
  /** Asked before each model call; absent, every call is allowed. */
  beforeModelCall?: ModelCallGate;
};

export type RunSummary = {
  status: "idle" | "failed" | "stopped" | "skipped";
  steps: number;
  modelCalls: number;
  costUsd: number;
};

export const ACK_TEXT: Record<SteerDecision, string> = {
  steer: "Seen. I am changing course to include this.",
  queue: "Seen. I will answer this when the current answer is done.",
};

export const FAILED_TEXT = "The run failed. Send a message to try again.";

/** Run the agent on the thread of a job. */
export async function runAgentTurn(job: RunJob, deps: RunDeps): Promise<RunSummary> {
  const { threadId } = job.payload as AgentRunPayload;
  const thread = await deps.store.getThread(threadId);
  if (!thread || thread.runJobId !== job.id) {
    return { status: "skipped", steps: 0, modelCalls: 0, costUsd: 0 };
  }
  const run = new Run(job.id, thread, deps);
  try {
    return await run.execute();
  } catch (error) {
    await run.fail(error);
    throw error;
  }
}

class Run {
  private steps = 0;
  private modelCalls = 0;
  private costUsd = 0;
  private traceStored = false;
  private userId: string | null = null;
  private toolset: AgentToolset | undefined;

  constructor(
    private readonly runJobId: string,
    private readonly thread: AgentThread,
    private readonly deps: RunDeps,
  ) {}

  async execute(): Promise<RunSummary> {
    const { store } = this.deps;
    const history = await store.listMessages(this.thread.id);
    const taken = await store.takeNewMessages(this.thread.id, this.runJobId);
    this.userId = taken[0]?.authorId ?? null;
    const takenIds = new Set(taken.map((message) => message.id));
    const conversation = historyMessages(history.filter((message) => !takenIds.has(message.id)));
    conversation.push(...taken.map(userMessage));
    let work = taken.map(messageText).join("\n");
    const queued: AgentMessage[] = [];
    this.toolset = await this.deps.toolset(this.thread);

    while (true) {
      const stop = await this.mayCall();
      if (stop) return this.finish("stopped", stop);
      if (this.steps >= this.deps.maxSteps) {
        return this.finish("stopped", `The run stopped after ${this.deps.maxSteps} steps.`);
      }
      const step = await this.call(this.deps.models.strong, () =>
        this.deps.model.step({
          model: this.deps.models.strong,
          system: projectAgentSystemPrompt(),
          messages: conversation,
          tools: this.toolset?.tools ?? {},
        }),
      );
      this.steps += 1;
      conversation.push(...step.responseMessages);
      await this.writeStep(step);
      await store.heartbeat(this.thread.id);

      let steered = false;
      for (const message of await store.takeNewMessages(this.thread.id, this.runJobId)) {
        const decision = step.finished ? "queue" : await this.decide(work, message);
        await this.acknowledge(message, decision);
        if (decision === "steer") {
          conversation.push(userMessage(message));
          work = `${work}\n${messageText(message)}`;
          steered = true;
        } else {
          queued.push(message);
        }
      }
      if (!step.finished || steered) continue;
      if (
        queued.length === 0 &&
        (await store.finishRun(this.thread.id, this.runJobId, { status: "idle" }))
      ) {
        return this.summary("idle");
      }
      // Answer what waited: the queued messages, and any that came after the last check.
      const next = [...queued.splice(0), ...(await this.takeAndAcknowledge())];
      conversation.push(...next.map(userMessage));
      work = next.map(messageText).join("\n");
    }
  }

  /** Leave the thread failed, with a message that says so. */
  async fail(error: unknown): Promise<void> {
    try {
      await this.deps.store.appendMessage({
        threadId: this.thread.id,
        projectId: this.thread.projectId,
        author: "system",
        parts: [{ type: "text", text: FAILED_TEXT }],
        runJobId: this.runJobId,
      });
    } finally {
      await this.deps.store.finishRun(this.thread.id, this.runJobId, {
        status: "failed",
        error: `${FAILED_TEXT} (${error instanceof Error ? error.name : "error"})`,
      });
    }
  }

  /** Why the next model call may not run, or null when it may. */
  private async mayCall(): Promise<string | null> {
    if (this.costUsd >= this.deps.budgetUsd) {
      return `The run stopped: it reached its budget of $${this.deps.budgetUsd.toFixed(2)}.`;
    }
    const gate = await this.deps.beforeModelCall?.({
      organizationId: this.thread.organizationId,
      userId: this.userId,
    });
    return gate && !gate.allowed ? gate.message : null;
  }

  private async decide(work: string, message: AgentMessage): Promise<SteerDecision> {
    if (await this.mayCall()) return "queue";
    const { decision } = await this.call(this.deps.models.cheap, () =>
      this.deps.model.decide({
        model: this.deps.models.cheap,
        work,
        message: messageText(message),
      }),
    );
    return decision;
  }

  /** One model call: tracked, metered, and the run's trace link stored after the first. */
  private async call<T extends { usage: StepUsage }>(
    model: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const result = await this.deps.track(model, work);
    const costUsd = this.deps.price(model, result.usage);
    this.modelCalls += 1;
    this.costUsd += costUsd;
    await this.deps.store.recordUsage({
      organizationId: this.thread.organizationId,
      projectId: this.thread.projectId,
      userId: this.userId,
      agent: this.thread.agent,
      threadId: this.thread.id,
      runJobId: this.runJobId,
      model,
      ...result.usage,
      costUsd,
    });
    const traceId = this.traceStored ? undefined : this.deps.traceId();
    if (traceId) {
      this.traceStored = true;
      await this.deps.store.setTraceId(this.thread.id, traceId);
    }
    return result;
  }

  private async writeStep(step: StepResult): Promise<void> {
    const parts: MessagePart[] = step.toolCalls.map((call) => this.toolPart(call));
    if (step.text.trim()) parts.push({ type: "text", text: step.text.trim() });
    if (parts.length === 0) return;
    await this.deps.store.appendMessage({
      threadId: this.thread.id,
      projectId: this.thread.projectId,
      author: "agent",
      parts,
      runJobId: this.runJobId,
    });
  }

  private toolPart(call: StepResult["toolCalls"][number]): ToolCallPart {
    const input = isRecord(call.input) ? call.input : {};
    if (call.toolName === INVOKE_TOOL_ID && typeof input.toolId === "string") {
      const operationId = input.toolId;
      const args = isRecord(input.args) ? input.args : {};
      const risk = this.toolset?.riskOf(operationId);
      return {
        type: "tool",
        toolCallId: call.toolCallId,
        name: operationId,
        args: this.toolset?.redactArgs(operationId, args) ?? {},
        ...(risk ? { risk } : {}),
        ...invokeOutcome(call),
      };
    }
    if (call.toolName === SEARCH_CAPABILITIES_ID) {
      return {
        type: "tool",
        toolCallId: call.toolCallId,
        name: SEARCH_CAPABILITIES_ID,
        args: typeof input.query === "string" ? { query: input.query } : {},
        status: call.error ? "error" : "ok",
        summary: searchSummary(call.output),
      };
    }
    const risk = this.toolset?.riskOf(call.toolName);
    const output = isRecord(call.output) ? call.output : {};
    return {
      type: "tool",
      toolCallId: call.toolCallId,
      name: call.toolName,
      args: {},
      ...(risk ? { risk } : {}),
      status: call.error ? "error" : output.isError === true ? "refused" : "ok",
      ...(typeof output.summary === "string" ? { summary: output.summary } : {}),
    };
  }

  private async acknowledge(message: AgentMessage, decision: SteerDecision): Promise<void> {
    await this.deps.store.appendMessage({
      threadId: this.thread.id,
      projectId: this.thread.projectId,
      author: "agent",
      parts: [
        { type: "ack", messageId: message.id, decision },
        { type: "text", text: ACK_TEXT[decision] },
      ],
      runJobId: this.runJobId,
    });
  }

  private async takeAndAcknowledge(): Promise<AgentMessage[]> {
    const taken = await this.deps.store.takeNewMessages(this.thread.id, this.runJobId);
    for (const message of taken) await this.acknowledge(message, "queue");
    return taken;
  }

  private async finish(status: "stopped", message: string): Promise<RunSummary> {
    await this.deps.store.appendMessage({
      threadId: this.thread.id,
      projectId: this.thread.projectId,
      author: "system",
      parts: [{ type: "text", text: message }],
      runJobId: this.runJobId,
    });
    await this.deps.store.finishRun(this.thread.id, this.runJobId, { status, error: message });
    return this.summary(status);
  }

  private summary(status: RunSummary["status"]): RunSummary {
    return { status, steps: this.steps, modelCalls: this.modelCalls, costUsd: this.costUsd };
  }
}

/**
 * The earlier turns of the thread, as the model reads them: the people's text, the agent's answers,
 * and one line per earlier tool call (its name and outcome, never its result), so the agent knows
 * what it checked.
 */
function historyMessages(messages: readonly AgentMessage[]): ModelMessage[] {
  return messages.flatMap((message): ModelMessage[] => {
    if (message.parts.some((part) => part.type === "ack")) return [];
    const text = messageText(message);
    if (message.author === "human" || message.author === "routine") {
      return text ? [{ role: "user", content: text }] : [];
    }
    if (message.author !== "agent") return [];
    const calls = message.parts.flatMap((part) =>
      part.type === "tool" ? [`(Called ${part.name}: ${part.status}.)`] : [],
    );
    const content = [...calls, text].filter(Boolean).join("\n");
    return content ? [{ role: "assistant", content }] : [];
  });
}

function userMessage(message: AgentMessage): ModelMessage {
  return { role: "user", content: messageText(message) };
}

/** How an `invoke_tool` call went, in a short line that holds none of the result's data. */
function invokeOutcome(
  call: StepResult["toolCalls"][number],
): Pick<ToolCallPart, "status" | "summary"> {
  const output = call.output;
  if (call.error || !isRecord(output)) return { status: "error", summary: "The tool failed." };
  if (output.error === "needs_proposal") {
    return { status: "refused", summary: "Needs a proposal: it changes state." };
  }
  if (output.isError === true) {
    return { status: "error", summary: typeof output.error === "string" ? output.error : "error" };
  }
  if (output.ok === false) {
    return { status: "error", summary: typeof output.error === "string" ? output.error : "error" };
  }
  return { status: "ok", ...(output.truncated === true ? { summary: "truncated" } : {}) };
}

function searchSummary(output: unknown): string | undefined {
  if (!isRecord(output) || !isRecord(output.tools) || !Array.isArray(output.tools.groups)) {
    return undefined;
  }
  const ids = (output.tools.groups as Array<{ hits?: Array<{ toolId?: string }> }>).flatMap(
    (group) => (group.hits ?? []).flatMap((hit) => (hit.toolId ? [hit.toolId] : [])),
  );
  return ids.length ? `Found ${ids.slice(0, 5).join(", ")}` : "Found nothing";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
