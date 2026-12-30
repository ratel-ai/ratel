import { matchesAnyPath } from "../glob";
import type { DiffFile } from "../selection/diff";
import { DEFAULT_RULES } from "../selection/select";

/**
 * Which code agents a pull request changes (RAT-2216): the PR comment names them, and `post.ts`
 * says which pull requests get one. Read from the changed paths and lines alone, against the agents' facts of
 * the last detection (`code_agents`): no facts of the base or the head commit are read, so it says
 * only what the diff shows, never more.
 *
 * A changed file belongs to the agent with the deepest folder that holds it; a file that no
 * folder holds, in an app of agents found by key, belongs to each of them. In that folder:
 * - a prompt file (`prompts/**`, `*.prompt`, a system prompt) changes that prompt;
 * - docs, CI and tests (the selection's `ignore` rules) change nothing;
 * - any other file is a code change. Its changed lines can also name more: a removed line that a
 *   known prompt holds changes that prompt; a path or a line naming a tool of the agent changes
 *   that tool; a removed line that holds the agent's model changes the model, to the new value
 *   when an added line is the same line with another model in its place.
 */

/** An agent as the detection last saw it. */
export type AgentFacts = {
  name: string;
  /** The project folder that holds it; `""` is the repository's root. */
  folder: string;
  /**
   * The folder of its app, for an agent found by its agent key (its `folder` is then its entry
   * point's folder): a changed file there that no agent's folder holds is each such agent's.
   */
  appFolder?: string;
  model: string | null;
  prompts: { name: string; text: string }[];
  tools: string[];
};

/** What a pull request changes in one agent. */
export type AgentChange = {
  name: string;
  folder: string;
  /** Changed code files, not prompts, docs or tests. */
  files: string[];
  /** Changed prompts: a prompt file's path, or a known prompt's name. */
  prompts: string[];
  /** Tools of the agent the change names. */
  tools: string[];
  /** The model line changed: from the agent's model to the new one (null: not read). */
  model: { from: string; to: string | null } | null;
};

/** A changed line shorter than this names no prompt: `}` or `"""` is in every prompt. */
const MIN_PROMPT_LINE = 12;
const MAX_MODEL = 100;
const SYSTEM_PROMPT = DEFAULT_RULES.global
  .filter((rule) => rule.why === "changes the system prompt")
  .map((rule) => rule.pattern);
const PROMPT_FILES = [...SYSTEM_PROMPT, ...DEFAULT_RULES.prompts];
const WORD = /[A-Za-z][A-Za-z0-9_-]*/g;

/** `refund_order`, `refundOrder` and `Refund-Order` are one name. */
const norm = (name: string) => name.toLowerCase().replace(/[_-]/g, "");

const stem = (path: string) => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.indexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
};

const trimFolder = (folder: string) => folder.replace(/^\.\/?/, "").replace(/\/+$/, "");

/** The path inside the folder, or null when the folder does not hold it. */
function inside(folder: string, path: string): string | null {
  if (folder === "") return path;
  return path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : null;
}

/** The agents the files change, in the order of `agents`. */
export function changedAgents(
  files: readonly DiffFile[],
  agents: readonly AgentFacts[],
): AgentChange[] {
  const folders = agents.map((agent) => trimFolder(agent.folder));
  const owned = agents.map(() => [] as DiffFile[]);
  for (const file of files) {
    const holders = folders
      .map((folder, i) => ({ i, folder }))
      .filter(({ folder }) => inside(folder, file.path) !== null);
    const deepest = Math.max(-1, ...holders.map(({ folder }) => folder.length));
    for (const { i, folder } of holders) {
      if (folder.length === deepest) owned[i].push(file);
    }
    if (holders.length > 0) continue;
    // A shared file of an app of agents found by key (a helper, a client) is each of theirs.
    agents.forEach((agent, i) => {
      if (
        agent.appFolder !== undefined &&
        inside(trimFolder(agent.appFolder), file.path) !== null
      ) {
        owned[i].push(file);
      }
    });
  }
  return agents
    .map((agent, i) => changeOf(agent, folders[i], owned[i]))
    .filter((change): change is AgentChange => change !== null);
}

function changeOf(
  agent: AgentFacts,
  folder: string,
  files: readonly DiffFile[],
): AgentChange | null {
  const code: DiffFile[] = [];
  const prompts = new Set<string>();
  for (const file of files) {
    const path = inside(folder, file.path) ?? file.path;
    if (matchesAnyPath(PROMPT_FILES, path)) prompts.add(file.path);
    else if (!matchesAnyPath(DEFAULT_RULES.ignore, path)) code.push(file);
  }
  const removed = code.flatMap((file) => file.removed);
  for (const prompt of agent.prompts) {
    const named = removed.some((line) => {
      const text = line.trim();
      return text.length >= MIN_PROMPT_LINE && prompt.text.includes(text);
    });
    if (named) prompts.add(prompt.name);
  }
  const tools = toolsNamed(agent.tools, code);
  const model = modelChange(agent.model, code);
  const changed = code.length > 0 || prompts.size > 0;
  if (!changed) return null;
  return {
    name: agent.name,
    folder,
    files: code.map((file) => file.path),
    prompts: [...prompts],
    tools,
    model,
  };
}

/**
 * The agent's tools that a changed file is named after, or that the changed lines name a different
 * number of times after than before: a line rewritten around a tool's name leaves that tool alone.
 */
function toolsNamed(tools: readonly string[], files: readonly DiffFile[]): string[] {
  const stems = new Set(files.map((file) => norm(stem(file.path))));
  const balance = new Map<string, number>();
  const tally = (lines: readonly string[], sign: 1 | -1) => {
    for (const line of lines) {
      for (const word of line.match(WORD) ?? []) {
        balance.set(norm(word), (balance.get(norm(word)) ?? 0) + sign);
      }
    }
  };
  for (const file of files) {
    tally(file.added, 1);
    tally(file.removed, -1);
  }
  return tools.filter((tool) => stems.has(norm(tool)) || (balance.get(norm(tool)) ?? 0) !== 0);
}

/**
 * The model change: a removed line that holds the agent's model, and, when an added line of the
 * same file is that line with another value in the model's place, the new value.
 */
function modelChange(model: string | null, files: readonly DiffFile[]): AgentChange["model"] {
  if (!model) return null;
  let found: AgentChange["model"] = null;
  for (const file of files) {
    for (const line of file.removed) {
      const at = line.indexOf(model);
      if (at < 0) continue;
      const prefix = line.slice(0, at);
      const suffix = line.slice(at + model.length);
      const to = file.added
        .filter(
          (one) =>
            one.length > prefix.length + suffix.length &&
            one.startsWith(prefix) &&
            one.endsWith(suffix),
        )
        .map((one) => one.slice(prefix.length, one.length - suffix.length))
        .find((one) => one !== model && one.length <= MAX_MODEL);
      if (to) return { from: model, to };
      found = { from: model, to: null };
    }
  }
  return found;
}
