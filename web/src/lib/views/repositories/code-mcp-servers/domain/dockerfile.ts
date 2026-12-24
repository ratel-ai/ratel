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

/** Each file and folder, and the names in each folder. */
export type FileIndex = {
  /** The steps that are left for the wildcards of all Dockerfiles. With none, no wildcard matches. */
  budget: { steps: number };
  paths: ReadonlySet<string>;
  children: ReadonlyMap<string, readonly string[]>;
};

// The repository is code that nobody checked, and this runs in the worker: each limit keeps one
// Dockerfile from taking its time.
const MAX_CHARS = 200_000;
const MAX_STAGES = 50;
const MAX_SOURCES = 200;
const MAX_SOURCE_CHARS = 1_000;
const MAX_DEPTH = 30;
const MAX_CHILDREN = 2_000;
const MAX_STEPS = 20_000_000;
const STAGE_NAME = /^[a-z][a-z0-9_.-]{0,127}$/;

export function readDockerfile(path: string, text: string, files: FileIndex): DockerfileFacts {
  const instructions = instructionsOf(text.slice(0, MAX_CHARS));
  return { path, stages: stagesOf(instructions), context: contextOf(path, instructions, files) };
}

/** The files of a repository, one time for all its Dockerfiles. */
export function indexFiles(files: Iterable<string>): FileIndex {
  const paths = new Set<string>();
  const children = new Map<string, string[]>();
  for (const file of files) {
    for (let path = file; path !== "" && !paths.has(path); path = dirname(path)) {
      paths.add(path);
      const folder = dirname(path);
      const names = children.get(folder) ?? [];
      if (names.length < MAX_CHILDREN) names.push(path.slice(folder ? folder.length + 1 : 0));
      children.set(folder, names);
    }
  }
  return { budget: { steps: MAX_STEPS }, paths, children };
}

function stagesOf(instructions: readonly Instruction[]): DockerStage[] {
  const stages: Array<{ name: string | null; env: number | null; exposed: number | null }> = [];
  for (const { word, rest } of instructions) {
    const stage = stages.at(-1);
    if (word === "FROM") {
      if (stages.length === MAX_STAGES) break;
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
  return stages.map(({ name, env, exposed }) => ({ name, port: env ?? exposed }));
}

function contextOf(
  path: string,
  instructions: readonly Instruction[],
  files: FileIndex,
): DockerfileFacts["context"] {
  const folder = dirname(path);
  const own = { path: folder || ".", certain: false };
  const sources = instructions
    .flatMap(({ word, rest }) => (word === "COPY" || word === "ADD" ? sourcesOf(rest) : []))
    .slice(0, MAX_SOURCES);
  if (sources.length === 0) return own;
  let context = folder;
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    if (sources.every((source) => has(files, context, source))) {
      return { path: context || ".", certain: true };
    }
    if (context === "") return own;
    context = dirname(context);
  }
  return own;
}

/** The files and folders of the context that a COPY names. `.` is in each folder, so it is left out. */
function sourcesOf(rest: string): string[] {
  const words = rest.split(/\s+/);
  const first = words.findIndex((word) => !word.startsWith("--"));
  if (first === -1 || words.slice(0, first).some((flag) => flag.startsWith("--from="))) return [];
  let parts: unknown = words.slice(first);
  if (words[first]?.startsWith("[")) {
    try {
      parts = JSON.parse(words.slice(first).join(" "));
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parts)) return [];
  return parts.slice(0, -1).flatMap((part) => {
    if (typeof part !== "string" || /[$]|^<<|^[a-z]{1,10}:\/\/|^git@/.test(part)) return [];
    const names = part.split("/").filter((name) => name !== "" && name !== ".");
    return names.length === 0 ? [] : [names.join("/")];
  });
}

/** Whether the context has the source. The names after the first one with a wildcard are not read. */
function has({ budget, paths, children }: FileIndex, context: string, source: string): boolean {
  if (source.length > MAX_SOURCE_CHARS) return false;
  const names = source.split("/");
  const wild = names.findIndex((name) => /[*?]/.test(name));
  if (wild === -1) return paths.has(under(context, source));
  const folder = under(context, names.slice(0, wild).join("/"));
  const pattern = names[wild] ?? "";
  return (children.get(folder) ?? []).some((name) => matches(pattern, name, budget));
}

function under(folder: string, path: string): string {
  return folder && path ? `${folder}/${path}` : folder || path;
}

/** `*` and `?` as in a shell. It goes back to the last `*` only. */
function matches(pattern: string, name: string, budget: FileIndex["budget"]): boolean {
  let at = 0;
  let star = -1;
  let from = 0;
  let index = 0;
  while (index < name.length) {
    if (budget.steps-- <= 0) return false;
    if (pattern[at] === "*") {
      star = at++;
      from = index;
    } else if (pattern[at] === "?" || (at < pattern.length && pattern[at] === name[index])) {
      at++;
      index++;
    } else if (star !== -1) {
      at = star + 1;
      index = ++from;
    } else return false;
  }
  while (pattern[at] === "*" && budget.steps-- > 0) at++;
  return at === pattern.length;
}

/** The instructions, each on one line, with no comment and no heredoc. */
function instructionsOf(text: string): Instruction[] {
  const out: Instruction[] = [];
  let open: string[] = [];
  let heredoc: string | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (heredoc !== null) {
      if (line === heredoc) heredoc = null;
      continue;
    }
    if (line.startsWith("#")) continue;
    if (line.endsWith("\\")) {
      open.push(line.slice(0, -1));
      continue;
    }
    const joined = [...open, line].join(" ").trim();
    open = [];
    const word = /^[A-Za-z]+(?=\s)/.exec(joined)?.[0];
    if (!word) continue;
    const rest = joined.slice(word.length).trim();
    heredoc = /<<-?["']?(\w+)/.exec(rest)?.[1] ?? null;
    out.push({ word: word.toUpperCase(), rest });
  }
  return out;
}

function portOf(text: string): number | null {
  const port = /^\d{1,5}$/.test(text) ? Number(text) : 0;
  return port >= 1 && port <= 65535 ? port : null;
}
