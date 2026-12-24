import { dirname } from "../../code-agents/domain/paths";

/**
 * What a Dockerfile says about the container of a server (no I/O): its stages with the port of
 * each one, and the build context that its COPY lines need. It keeps no other value: an ENV line
 * can hold a secret.
 */
export type DockerfileFacts = {
  /** From the root of the repository. */
  path: string;
  stages: DockerStage[];
  /** `certain`: each file that it copies by name is there, and not in a folder nearer to it. */
  context: { path: string; certain: boolean };
};

/** `name`: what `docker build --target` takes; null for a stage with no name. */
export type DockerStage = { name: string | null; port: number | null };

type Instruction = { word: string; rest: string };

const MAX_STAGES = 50;
const STAGE_NAME = /^[a-z][a-z0-9_.-]{0,127}$/;

export function readDockerfile(
  path: string,
  text: string,
  files: ReadonlySet<string>,
): DockerfileFacts {
  const instructions = instructionsOf(text);
  return { path, stages: stagesOf(instructions), context: contextOf(path, instructions, files) };
}

function stagesOf(instructions: readonly Instruction[]): DockerStage[] {
  const stages: Array<{ name: string | null; env: number | null; exposed: number | null }> = [];
  for (const { word, rest } of instructions) {
    const stage = stages.at(-1);
    if (word === "FROM") {
      const [image, as, name] = rest.split(/\s+/).filter((part) => !part.startsWith("--"));
      // A stage starts with the environment of the stage or the image below it.
      const below = stages.find((one) => one.name !== null && one.name === image?.toLowerCase());
      const own = as?.toLowerCase() === "as" ? (name?.toLowerCase() ?? "") : "";
      stages.push({
        name: STAGE_NAME.test(own) ? own : null,
        env: below?.env ?? null,
        exposed: below?.exposed ?? null,
      });
    } else if (word === "ENV" && stage) {
      const value = /(?:^|\s)PORT(?:=|\s+)["']?([^\s"']+)["']?(?=\s|$)/.exec(rest)?.[1];
      if (value !== undefined) stage.env = portOf(value);
    } else if (word === "EXPOSE" && stage) {
      const tcp = rest.split(/\s+/).flatMap((one) => portOf(one.replace(/\/tcp$/i, "")) ?? []);
      if (tcp[0] !== undefined) stage.exposed = tcp[0];
    }
  }
  return stages
    .slice(0, MAX_STAGES)
    .map(({ name, env, exposed }) => ({ name, port: env ?? exposed }));
}

function contextOf(
  path: string,
  instructions: readonly Instruction[],
  files: ReadonlySet<string>,
): DockerfileFacts["context"] {
  const folder = dirname(path);
  const own = { path: folder || ".", certain: false };
  const sources = instructions.flatMap(({ word, rest }) =>
    word === "COPY" || word === "ADD" ? sourcesOf(rest) : [],
  );
  if (sources.length === 0) return own;
  const all = [...files];
  const has = (context: string, source: string) => {
    const matches = matcher(context ? `${context}/${source}` : source);
    return all.some(matches);
  };
  for (let context = folder; ; context = dirname(context)) {
    if (sources.every((source) => has(context, source))) {
      return { path: context || ".", certain: true };
    }
    if (context === "") return own;
  }
}

/** The files and folders of the context that a COPY names. `.` is in each folder, so it is left out. */
function sourcesOf(rest: string): string[] {
  const flags = /^(?:--\S+\s+)*/.exec(rest)?.[0] ?? "";
  if (/--from=/.test(flags)) return [];
  const args = rest.slice(flags.length).trim();
  let parts: unknown;
  try {
    parts = args.startsWith("[") ? JSON.parse(args) : args.split(/\s+/);
  } catch {
    return [];
  }
  if (!Array.isArray(parts)) return [];
  return parts.slice(0, -1).flatMap((part) => {
    if (typeof part !== "string" || /[$]|^<<|^[a-z]+:\/\/|^git@/.test(part)) return [];
    const source = part.replace(/^(\.?\/)+/, "").replace(/\/+$/, "");
    return source === "" || source === "." ? [] : [source];
  });
}

/** Whether a file is the source, is in it, or matches its wildcards. */
function matcher(source: string): (file: string) => boolean {
  if (!/[*?]/.test(source)) return (file) => file === source || file.startsWith(`${source}/`);
  const pattern = source
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*+/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  const whole = new RegExp(`^${pattern}(/|$)`);
  return (file) => whole.test(file);
}

/** The instructions, each on one line, with no comment and no heredoc. */
function instructionsOf(text: string): Instruction[] {
  const out: Instruction[] = [];
  let open = "";
  let heredoc: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (heredoc !== null) {
      if (line.trim() === heredoc) heredoc = null;
      continue;
    }
    if (/^\s*#/.test(line)) continue;
    const joined = `${open}${line.trim()}`;
    if (joined.endsWith("\\")) {
      open = `${joined.slice(0, -1)} `;
      continue;
    }
    open = "";
    const [, word, rest] = /^([A-Za-z]+)\s+(.+)$/.exec(joined) ?? [];
    if (!word || rest === undefined) continue;
    heredoc = /<<-?\s*["']?(\w+)["']?/.exec(rest)?.[1] ?? null;
    out.push({ word: word.toUpperCase(), rest: rest.trim() });
  }
  return out;
}

function portOf(text: string): number | null {
  const port = /^\d{1,5}$/.test(text) ? Number(text) : 0;
  return port >= 1 && port <= 65535 ? port : null;
}
