import type { DockerfileFacts } from "../repositories/code-mcp-servers/domain/dockerfile";
import type { EvalProfile } from "./domain/profile";
import { type CodeFacts, type CodeSettings, codeSettings } from "./domain/settings";
import type { TraceCase } from "./trace-cases";

/**
 * The text of the forms on the page of an MCP server, read into what the routes take. Pure: the
 * client imports it. The server checks each value again (`profileSchema`, `rowProblem`).
 */
export type ProfileDraft = {
  transport: EvalProfile["transport"];
  dockerfile: string;
  /** Empty: the last stage. */
  buildTarget: string;
  port: string;
  path: string;
  /** One argument on each line. Empty: the command of the image. */
  command: string;
  buildContext: string;
  seedCommand: string;
  /** `NAME=value` on each line. */
  env: string;
  /** Empty: no token. */
  tokenSecret: string;
  disposableData: boolean;
  /** `YYYY-MM-DD`. Empty: the current date. */
  agentDate: string;
};

/** A row that a person took from a trace names its turn. */
type FromTrace = Partial<Pick<TraceCase, "turnId" | "earlierTurns">>;
export type CallDraft = FromTrace & { name: string; tool: string; args: string };

/** A task for the reference agent: what the user asks, and the answer that is correct. */
export type TaskDraft = FromTrace & { name: string; request: string; expected: string };

type Read<T> = { ok: true; value: T } | { ok: false; error: string };

export function profileDraftOf(profile: EvalProfile): ProfileDraft {
  return {
    transport: profile.transport,
    dockerfile: profile.dockerfile ?? "",
    buildTarget: profile.buildTarget ?? "",
    port: String(profile.port),
    path: profile.path,
    command: (profile.command ?? []).join("\n"),
    buildContext: profile.buildContext ?? "",
    seedCommand: profile.seedCommand ?? "",
    env: Object.entries(profile.env)
      .map(([name, value]) => `${name}=${value}`)
      .join("\n"),
    tokenSecret: profile.tokenSecret ?? "",
    disposableData: profile.disposableData,
    agentDate: profile.agentDate ?? "",
  };
}

/** What the code shows for the Dockerfile and the stage on the form. The path needs the server. */
export function draftSettings(
  draft: Pick<ProfileDraft, "dockerfile" | "buildTarget">,
  dockerfiles: readonly DockerfileFacts[],
): Omit<CodeSettings, "path"> {
  const { path: _, ...settings } = codeSettings(factsOf(dockerfiles), {
    dockerfile: draft.dockerfile || null,
    buildTarget: draft.buildTarget || null,
  });
  return settings;
}

/** The form after a person chose a Dockerfile or a stage: what followed the old one follows the new. */
export function chooseImage(
  draft: ProfileDraft,
  change: { dockerfile: string } | { buildTarget: string },
  dockerfiles: readonly DockerfileFacts[],
): ProfileDraft {
  const old = draftSettings(draft, dockerfiles);
  const next =
    "dockerfile" in change
      ? codeSettings(factsOf(dockerfiles), change)
      : draftSettings({ ...draft, ...change }, dockerfiles);
  const follow = (field: "buildContext" | "port") => {
    const value = (settings: typeof old) => String(settings[field].value ?? "");
    // An empty context is the default, so it follows too.
    return draft[field] === value(old) || draft[field] === "" ? value(next) : draft[field];
  };
  return {
    ...draft,
    buildTarget: next.buildTarget.value ?? "",
    ...change,
    buildContext: follow("buildContext"),
    port: follow("port"),
  };
}

function factsOf(dockerfiles: readonly DockerfileFacts[]): CodeFacts {
  const container = { dockerfiles: [...dockerfiles], endpoint: null };
  return { transports: [], dockerfilePath: null, container };
}

/** The fields of the profile that the form has. The hosts and the secret names have their own. */
export function profileOfDraft(
  draft: ProfileDraft,
): Read<Omit<EvalProfile, "hosts" | "secretNames">> {
  const env: Record<string, string> = {};
  for (const line of lines(draft.env)) {
    const at = line.indexOf("=");
    if (at < 1) return { ok: false, error: `Write each variable as NAME=value: "${line}".` };
    env[line.slice(0, at).trim()] = line.slice(at + 1);
  }
  const command = lines(draft.command);
  return {
    ok: true,
    value: {
      transport: draft.transport,
      dockerfile: draft.dockerfile || null,
      buildTarget: draft.buildTarget || null,
      port: Number(draft.port),
      path: draft.path.trim(),
      command: command.length === 0 ? null : command,
      buildContext: draft.buildContext.trim() || null,
      seedCommand: draft.seedCommand.trim() || null,
      env,
      tokenSecret: draft.tokenSecret || null,
      disposableData: draft.disposableData,
      agentDate: draft.agentDate.trim() || null,
    },
  };
}

/** The rows of an eval of direct calls. */
export function callRowsOf(
  drafts: readonly CallDraft[],
): Read<Array<FromTrace & { name: string; input: { tool: string; arguments: object } }>> {
  const rows = [];
  for (const [index, draft] of drafts.entries()) {
    const name = draft.name.trim() || `Call ${index + 1}`;
    if (!draft.tool) return { ok: false, error: `${name}: choose a tool.` };
    let args: unknown;
    try {
      args = JSON.parse(draft.args.trim() || "{}");
    } catch {
      return { ok: false, error: `${name}: the arguments are not JSON.` };
    }
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
      return { ok: false, error: `${name}: the arguments are a JSON object, as {"id": "A1"}.` };
    }
    rows.push({ name, input: { tool: draft.tool, arguments: args }, ...sourceOf(draft) });
  }
  return { ok: true, value: rows };
}

/** The rows of an eval of agent tasks. */
export function taskRowsOf(
  drafts: readonly TaskDraft[],
): Read<Array<FromTrace & { name: string; input: string; expectedOutput: string | null }>> {
  const rows = [];
  for (const [index, draft] of drafts.entries()) {
    const name = draft.name.trim() || `Task ${index + 1}`;
    if (!draft.request.trim()) return { ok: false, error: `${name}: write the request.` };
    rows.push({
      name,
      input: draft.request.trim(),
      expectedOutput: draft.expected.trim() || null,
      ...sourceOf(draft),
    });
  }
  return { ok: true, value: rows };
}

/** A suggestion as a row of the form, which the person can change. */
export function taskDraftOf({ name, input, turnId, earlierTurns }: TraceCase): TaskDraft {
  const request = typeof input === "string" ? input : JSON.stringify(input);
  return { name, request, expected: "", turnId, earlierTurns };
}

export function callDraftOf({ name, input, turnId }: TraceCase): CallDraft {
  const { tool, arguments: args } = input as { tool: string; arguments: object };
  return { name, tool, args: JSON.stringify(args), turnId };
}

function sourceOf({ turnId, earlierTurns }: FromTrace): FromTrace {
  return { ...(turnId ? { turnId } : {}), ...(earlierTurns?.length ? { earlierTurns } : {}) };
}

function lines(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => line.trim() !== "");
}
