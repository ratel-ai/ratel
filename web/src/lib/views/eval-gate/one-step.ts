import type { ModelCall } from "./calls";
import { CANT_SIMULATE, notEnabledReason } from "./method";
import type { ReplayCall } from "./models";
import { nextReply, type PromptVariant, type ReplayDeps, replayInput, stopReason } from "./replay";
import {
  answeredCalls,
  captured,
  type RecordedCall,
  type Recording,
  readRecording,
  toReplayMessages,
} from "./scenario";
import type { RunRecord } from "./types";

/**
 * One step of a long run (ADR-0039): the model gets the recorded conversation up to one of its model
 * calls, and gives its next message or tool call. No tool runs, so a run of many calls costs one.
 */

/** A run with more model calls than this is long. */
export const MAX_FULL_CALLS = 6;

export interface RecordedStep {
  /** The recording as the model saw it at this call: its history is the conversation until here. */
  recording: Recording;
  /** What the run did until here: its answered calls, and what the agent said beside them. */
  done: RecordedCall[];
  said: string[];
  /** What the recorded model did at this call. */
  text: string;
  calls: ReplayCall[];
}

/**
 * The step to run again: the call that led to the first tool error, else the last call. It reads
 * only the recording, so each variant gets the same step. Null: the run is short, or its answers are
 * not captured, so it replays in full.
 */
export function stepOf(run: RunRecord, calls: readonly ModelCall[]): RecordedStep | null {
  if (calls.length <= MAX_FULL_CALLS) return null;
  const recording = readRecording(run, calls);
  if (!recording) return null;
  const points = calls.flatMap((call) => {
    const { payload } = call;
    if (!payload || !captured(call) || payload.messages.at(-1)?.role !== "assistant") return [];
    return [{ payload, model: call.model }];
  });
  const failed = new Set(recording.calls.flatMap(({ id, isError }) => (id && isError ? [id] : [])));
  const chosen =
    points.find(({ payload }) =>
      toReplayMessages(payload.messages.slice(-1)).some(
        (message) => message.role === "assistant" && message.calls.some(({ id }) => failed.has(id)),
      ),
    ) ?? points.at(-1);
  if (!chosen) return null;
  const { payload, model } = chosen;
  const history = toReplayMessages(payload.messages.slice(0, -1));
  const own = history.slice(recording.history.length);
  const [reply] = toReplayMessages(payload.messages.slice(-1));
  if (reply?.role !== "assistant") return null;
  return {
    recording: {
      ...recording,
      history,
      system: payload.system,
      model: model ?? recording.model,
    },
    done: answeredCalls(own),
    said: own.flatMap((message) =>
      message.role === "assistant" && message.text.trim() ? [message.text] : [],
    ),
    text: reply.text,
    calls: reply.calls,
  };
}

export type StepOutcome =
  | {
      ok: true;
      text: string;
      calls: ReplayCall[];
      model: string;
      /** The model of the recording, when another one took its place. */
      replacedModel: string | null;
      costUsd: number | null;
      latencyMs: number;
      /** It called the tools that the recorded model called, or answered as it did. */
      tookRecordedPath: boolean;
    }
  | { ok: false; reason: string };

/** Asks the agent one time, with another system prompt. */
export async function replayStep(
  { turnId }: RunRecord,
  { recording, calls }: RecordedStep,
  deps: ReplayDeps,
  prompt: PromptVariant,
): Promise<StepOutcome> {
  if (deps.halt?.reason) return { ok: false, reason: deps.halt.reason };
  const agent = deps.models.agent?.({ recordedModel: recording.model, recorded: calls });
  if (!agent) return { ok: false, reason: CANT_SIMULATE.noModel };
  if (deps.halt?.notEnabled?.has(agent.model)) {
    return { ok: false, reason: notEnabledReason(agent.model) };
  }
  try {
    const input = replayInput(recording, null, deps.toolDefs, prompt);
    const messages = [...recording.history];
    const { reply, costUsd } = await nextReply(agent, recording, input, messages, deps);
    const names = (some: readonly ReplayCall[]) => some.map(({ name }) => name).join(" ");
    return {
      ok: true,
      text: reply.text,
      calls: reply.calls,
      model: reply.model,
      replacedModel: recording.model && recording.model !== reply.model ? recording.model : null,
      costUsd,
      latencyMs: reply.latencyMs,
      tookRecordedPath: names(reply.calls) === names(calls),
    };
  } catch (err) {
    return { ok: false, reason: stopReason(err, turnId, deps) };
  }
}
