import { createHash } from "node:crypto";
import { withFeatureSpan } from "@/lib/contracts/feature-spans";
import type { UsageSubject } from "@/lib/contracts/usage-limits";
import type { ContainerRun } from "../sandboxes/container-run";
import type { RunResponse } from "../sandboxes/domain/contract";
import { imageTag } from "../sandboxes/image-build-job";
import type { RunProgram } from "../sandboxes/runs";
import type { ReferenceAgent } from "./agent/port";
import { directCallResponse, directCallSchema, toolRefusal } from "./domain/direct-call";
import type { EvalProfile } from "./domain/profile";
import { connectServer, type ServerClient, ServerFailure, type ServerTool } from "./server/client";
import { redactionOf } from "./server/redaction";
import { type EgressPolicy, ServerNotReady, withServer } from "./server/server-container";

/**
 * What a run of an MCP server does in its VM: it starts the server in a container of its own, does
 * the work with the client, and removes all of it. A trial never shares a container with another.
 */
export type ServerRunInput = {
  versionId: string;
  profile: EvalProfile;
  secrets: Record<string, string>;
  egress: EgressPolicy;
};

/** What the work gives: the answer of the run, or why Ratel did not do it. */
export type WorkResult =
  | { ok: true; response: RunResponse }
  | { ok: false; code: string; message: string; notRun: boolean };

export type ServerWork = (client: ServerClient, signal: AbortSignal) => Promise<WorkResult>;

export const RUN_TIMEOUT_S = 300;
/** The time that the start of the containers and their removal need beyond the work. */
const START_ROOM_S = 180;

export function serverProgram(input: ServerRunInput, work: ServerWork): RunProgram {
  const { versionId, profile, secrets, egress } = input;
  return {
    vmKey: vmKeyOf(versionId, egress.allow),
    network: {
      inbound: "closed",
      outbound: egress.allow.length > 0 ? { mode: "allow", allow: egress.allow } : { mode: "deny" },
    },
    timeoutS: RUN_TIMEOUT_S + START_ROOM_S,
    async run(vm, { id }): Promise<ContainerRun> {
      let startedAt = Date.now();
      const failed = (code: string, message: string, logs: string, cleaned: boolean) => ({
        answer: { ok: false as const, error: { code, message } },
        durationMs: Date.now() - startedAt,
        logs,
        cleaned,
      });
      try {
        const { result, logs, cleaned } = await withServer(
          vm,
          { runId: id, tag: imageTag(versionId), profile, secrets, egress },
          async (server) => {
            startedAt = Date.now();
            const ended = (code: string, message: string) => {
              const done: WorkResult = { ok: false, code, message, notRun: false };
              return { done, durationMs: Date.now() - startedAt };
            };
            let client: ServerClient;
            try {
              client = await connectServer(vm, server, redactionOf(Object.values(secrets)));
            } catch (error) {
              if (error instanceof ServerFailure) return ended("server_error", error.message);
              throw error;
            }
            const signal = AbortSignal.timeout(RUN_TIMEOUT_S * 1000);
            try {
              const done = await withFeatureSpan("mcp_evals", "server_work", () =>
                work(client, signal),
              );
              return { done, durationMs: Date.now() - startedAt };
            } catch (error) {
              if (signal.aborted) {
                return ended("timeout", `The run did not end in ${RUN_TIMEOUT_S} s.`);
              }
              if (error instanceof ServerFailure) return ended("server_error", error.message);
              throw error;
            } finally {
              await client.close().catch(() => undefined);
            }
          },
        );
        const { done, durationMs } = result;
        if (done.ok) return { answer: done, durationMs, logs, cleaned };
        return {
          ...failed(done.code, done.message, logs, cleaned),
          durationMs,
          notRun: done.notRun,
        };
      } catch (error) {
        // A failure of the VM itself goes to the runner.
        if (!(error instanceof ServerNotReady)) throw error;
        return failed("server_not_ready", error.message, error.logs, error.cleaned);
      }
    },
  };
}

/** Reads the tools of the server: the check of a build and of a profile. */
export function readTools(onTools: (tools: ServerTool[]) => Promise<void>): ServerWork {
  return async (client, signal) => {
    const tools = await client.tools(signal);
    await onTools(tools);
    return { ok: true, response: { output: { tools: tools.map(({ name }) => name) } } };
  };
}

/** Calls the one tool of the row. */
export function directCall(
  input: unknown,
  profile: Pick<EvalProfile, "disposableData">,
): ServerWork {
  return async (client, signal) => {
    const call = directCallSchema.safeParse(input);
    if (!call.success) {
      const message = `The row is not a direct call. Its input is {"tool": "<name>", "arguments": {}}.`;
      return { ok: false, code: "invalid_row", message, notRun: true };
    }
    const tool = (await client.tools(signal)).find(({ name }) => name === call.data.tool);
    if (!tool) {
      const message = `The server has no tool ${call.data.tool}.`;
      return { ok: false, code: "no_tool", message, notRun: false };
    }
    const refusal = toolRefusal(tool, profile.disposableData);
    if (refusal) return { ok: false, code: "tool_not_permitted", message: refusal, notRun: true };
    const answer = await client.call(tool.name, call.data.arguments, signal);
    return { ok: true, response: directCallResponse(call.data, answer) };
  };
}

/** Gives the request of the row to the reference agent, with the tools of the server. */
export function agentTask(
  input: unknown,
  profile: Pick<EvalProfile, "disposableData" | "agentDate">,
  subject: UsageSubject,
  agent: ReferenceAgent,
): ServerWork {
  return async (client, signal) =>
    agent.run({
      subject,
      input,
      date: profile.agentDate,
      tools: await client.tools(signal),
      refusal: (tool) => toolRefusal(tool, profile.disposableData),
      call: (name, args, callSignal) => client.call(name, args, callSignal),
      signal,
    });
}

/** A UUID of the version and its open hosts: runs with another network never share a VM. */
function vmKeyOf(versionId: string, hosts: readonly string[]): string {
  const hash = createHash("sha256")
    .update(JSON.stringify([versionId, [...hosts].sort()]))
    .digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
