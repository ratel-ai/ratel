import { getLogger } from "@/lib/platform/logger";
import { cutText, storable } from "@/lib/platform/storable";
import { ownerOf, projectsOf, type TreeFile } from "../../code-agents/domain/candidates";
import type { Language } from "../../code-agents/domain/frameworks";
import { localImports } from "../../code-agents/domain/imports";
import { basename, isFixturePath, isSecretPath } from "../../code-agents/domain/paths";
import { type Code, type Group, nameBefore, REACH, readCode, skipSpace } from "./code";
import {
  isServerModule,
  SERVER_RULES,
  type ServerFramework,
  type Transport,
  transportsOf,
} from "./frameworks";

/**
 * What one source file says about MCP servers (no I/O): the server it builds, the tools it
 * registers or defines, the transports it names and the files it imports. A digest is small, so a
 * search over every source of a repository keeps no source in memory.
 */

/** A name as the code writes it: the text, the imported constant that holds it, or null: computed. */
type NameRef = { text: string } | { imported: string } | null;

/** A tool that a file registers on a server (`receiver`). */
export type Registration = { name: NameRef; receiver: string | null };

export type FileDigest = {
  path: string;
  language: Language;
  /** The server this file builds. */
  server: {
    framework: ServerFramework;
    name: NameRef;
    /** The variable that holds it (`mcp = FastMCP("x")`). */
    variable: string | null;
    /** Its tools come from code that this file does not show (a low-level server, an API's schema). */
    dynamic: boolean;
  } | null;
  registered: Registration[];
  /** The names of objects that look like a tool: a name, a description, and a schema or a handler. */
  defined: NameRef[];
  transports: Transport[];
  /** The files of the repository it imports. */
  imports: string[];
  /** The short string constants it declares, by name. */
  constants: Record<string, string>;
};

/** What a search over the sources found: a digest per file, and the name of each project. */
export type SourceDigests = {
  files: ReadonlyMap<string, FileDigest>;
  /** The package name of each manifest, by the manifest's path. */
  packageNames: ReadonlyMap<string, string>;
};

/** A tool name, as MCP allows one: any other text is not the name of a tool. */
export const TOOL_NAME = /^[A-Za-z][\w./-]{0,127}$/;
export const MAX_NAME = 200;
/** The words that can say something about a server: a file with none of them has no server facts. */
const WORTH_PARSING =
  /McpServer|MCPServer|FastMCP|createMcpHandler|registerTool|registerAppTool|addTool|add_tool|\.tool\b|\bTool ?\(|\bdescription\b|[Tt]ransport|[Ss]treamable|stdio|_app\b/i;
const NAME_KEYS = ["name", "id", "toolName"] as const;
/** What a tool has beside its name and its description: an input schema or a handler. */
const TOOL_PARTS = [
  "inputSchema",
  "input_schema",
  "parameters",
  "params",
  "schema",
  "input",
  "execute",
  "handler",
  "run",
] as const;
const MAX_CONSTANT = 128;
const MAX_SERVER_BINDINGS = 30;
const PACKAGE_NAME = /^[ \t]*name[ \t]*=[ \t]*["']([^"'\n]{1,200})["']/m;

/** Reads the sources of a repository one by one, and keeps only their digests. */
export function sourceDigester(files: readonly TreeFile[]): {
  /** Whether a path is worth reading: a source of a project, or a project's manifest. */
  keep(path: string): boolean;
  read(path: string, text: string): void;
  result(): SourceDigests;
} {
  const projects = projectsOf(files);
  const manifests = new Set(projects.map((project) => project.manifestPath));
  const tree = new Set(files.map((file) => file.path));
  const placeOf = (path: string) => {
    if (isSecretPath(path) || isFixturePath(path)) return null;
    for (const language of ["python", "typescript"] as const) {
      const project = ownerOf(path, language, projects);
      if (project) return project;
    }
    return null;
  };
  const digests = new Map<string, FileDigest>();
  const packageNames = new Map<string, string>();
  return {
    keep: (path) => manifests.has(path) || placeOf(path) !== null,
    read(path, text) {
      if (manifests.has(path)) {
        const name = packageNameOf(path, text);
        if (name) packageNames.set(path, name);
        return;
      }
      const project = placeOf(path);
      // A file with a NUL is no source, and Postgres stores none.
      if (!project || text.includes("\0")) return;
      try {
        digests.set(path, digestSource(path, text, project, tree));
      } catch (error) {
        // One file that the rules cannot read must not hide the servers of the others.
        getLogger("repositories/code-mcp-servers").warn({ path, err: error }, "source not read");
      }
    },
    result: () => ({ files: digests, packageNames }),
  };
}

function digestSource(
  path: string,
  text: string,
  { language, folder }: { language: Language; folder: string },
  tree: ReadonlySet<string>,
): FileDigest {
  const code = readCode(path, text);
  const bindings = bindingsOf(code);
  // The shared rules of the imports read a source: they get one line for each import, no more.
  const source = importLines(code, bindings);
  const digest: FileDigest = {
    path,
    language,
    server: null,
    registered: [],
    defined: [],
    transports: [],
    imports: localImports({ path, source, folder, language }, tree),
    constants: constantsOf(code),
  };
  const importsServer = bindings.some((binding) => isServerModule(language, binding.module));
  if (importsServer || WORTH_PARSING.test(code.skeleton)) {
    const names = nameReader(code, bindings, digest.constants);
    digest.server = serverOf(code, language, bindings, names);
    digest.registered = code.python
      ? pythonRegistrations(code, names)
      : typescriptRegistrations(code, names, importsServer);
    digest.defined = code.python ? pythonDefinitions(code, names) : definitions(code, names);
    digest.transports = transportsOf(code.skeleton, transportOptions(code));
  }
  // A copy: a piece of the text would keep all of it in memory.
  return JSON.parse(JSON.stringify(digest));
}

// — Names ————————————————————————————————————————————————————————————————————————

type NameReader = (at: number) => NameRef;

/**
 * Reads the name written at an offset: a string, or a constant that is the whole value. A name that
 * the file also binds as a variable (a parameter, a loop) can be that variable: it is unknown.
 */
function nameReader(
  code: Code,
  bindings: readonly Binding[],
  constants: Readonly<Record<string, string>>,
): NameReader {
  let variables: Set<string> | null = null;
  const imports = new Map(bindings.map((binding) => [binding.local, binding.exported]));
  return (at) => {
    const text = code.stringAt(at);
    if (text !== null) return { text };
    const word = /^([A-Za-z_$][\w$]*) ?(?=[,)}\n]|as\b)/.exec(code.skeleton.slice(at, at + 210));
    if (!word) return null;
    variables ??= variablesOf(code);
    if (variables.has(word[1])) return null;
    if (Object.hasOwn(constants, word[1])) return { text: constants[word[1]] };
    const imported = imports.get(word[1]);
    return imported ? { imported } : null;
  };
}

/** The names that a file binds in a parameter list, a destructuring or a loop. */
function variablesOf(code: Code): Set<string> {
  const { skeleton, groups, python } = code;
  const out = new Set<string>();
  const add = (group: Group) => {
    const inside = skeleton.slice(group.open, Math.min(group.close, group.open + REACH));
    for (const [word] of inside.matchAll(/[A-Za-z_$][\w$]*/g)) out.add(word);
  };
  for (const group of groups.values()) {
    if (group.kind === "[" && python) continue;
    const before = nameBefore(skeleton, group.open);
    if (python) {
      if (group.kind === "(" && nameBefore(skeleton, before.start).name === "def") add(group);
    } else if (group.kind !== "(") {
      if (/^(const|let|var)$/.test(before.name)) add(group);
    } else if (!/^(if|while|switch|for|with)$/.test(before.name)) {
      const after = skeleton.slice(group.close + 1, group.close + 200);
      if (/^ ?(=>|\{|:[^;{}]{0,150}(=>|\{))/.test(after)) add(group);
    }
  }
  const loops = python
    ? /\bfor ([\w, ]{1,200}) in\b/g
    : /\b(?:const|let|var) ([\w$]+) (?:of|in)\b|([\w$]+) ?=>/g;
  for (const match of skeleton.matchAll(loops)) {
    for (const [word] of (match[1] ?? match[2]).matchAll(/[\w$]+/g)) out.add(word);
  }
  return out;
}

/** The constants of a file; a name with two values is left out. */
function constantsOf(code: Code): Record<string, string> {
  const out = new Map<string, string | null>();
  for (const [at, content] of code.strings) {
    if (content === "" || content.length > MAX_CONSTANT || code.stringAt(at) === null) continue;
    if (/[\n\\]/.test(content)) continue;
    const before = code.skeleton.slice(Math.max(0, at - 400), at);
    const name = (
      code.python
        ? /(?:^|\n)([A-Za-z_]\w*) ?(?::[^=\n]{1,100})?= ?$/
        : /\b(?:const|let|var) ([A-Za-z_$][\w$]*) ?(?::[^=;\n]{1,100})?= ?$/
    ).exec(before)?.[1];
    if (name) out.set(name, out.has(name) && out.get(name) !== content ? null : content);
  }
  return Object.fromEntries(
    [...out].filter((entry): entry is [string, string] => entry[1] !== null),
  );
}

// — Servers —————————————————————————————————————————————————————————————————————

function serverOf(
  code: Code,
  language: Language,
  bindings: readonly Binding[],
  names: NameReader,
): FileDigest["server"] {
  for (const rule of SERVER_RULES) {
    if (rule.language !== language) continue;
    // Each one is a search of the file: a real file imports a few.
    const candidates = bindings.filter(({ module }) => rule.module.test(module));
    for (const binding of candidates.slice(0, MAX_SERVER_BINDINGS)) {
      const local =
        binding.exported === "*"
          ? rule.exports.map((name) => `${binding.local}.${name}`)
          : rule.exports.includes(binding.exported)
            ? [binding.local]
            : [];
      for (const name of local) {
        const built = builtBy(code, name, rule.build);
        if (!built) continue;
        return {
          framework: rule.id,
          name: serverName(code, built.args, rule.id, names),
          variable: built.variable,
          // A low-level `Server` answers `tools/list` by itself; `from_openapi` reads a schema.
          dynamic: binding.exported === "Server" || built.factory,
        };
      }
    }
  }
  return null;
}

/** The first call that builds `name`: its arguments, and the variable that takes it. */
function builtBy(
  code: Code,
  name: string,
  build: "new" | "call",
): { args: Group; variable: string | null; factory: boolean } | null {
  const escaped = name.replace(/[$.]/g, "\\$&");
  const pattern =
    build === "new"
      ? new RegExp(`\\bnew ${escaped} ?(?:<[^()]{0,200}>)? ?\\(`, "g")
      : new RegExp(`(?<![\\w$.])${escaped}(\\.(?:from_|as_)\\w{1,40})? ?\\(`, "g");
  for (const match of code.skeleton.matchAll(pattern)) {
    // `def FastMCP(` and `function Server(` build nothing.
    if (/^(def|class|function)$/.test(nameBefore(code.skeleton, match.index).name)) continue;
    const args = code.groups.get(match.index + match[0].length - 1);
    if (!args) continue;
    const before = code.skeleton.slice(Math.max(0, match.index - 200), match.index);
    return {
      args,
      variable: /([\w$.]{1,100}) ?(?::[^=;\n]{1,80})?= ?$/.exec(before)?.[1] ?? null,
      factory: Boolean(match[1]),
    };
  }
  return null;
}

function serverName(
  code: Code,
  args: Group,
  framework: ServerFramework,
  names: NameReader,
): NameRef {
  if (code.python) {
    // The first argument of a call with keywords only is no name.
    const at = args.entries.get("name") ?? (isKeyword(code, args) ? undefined : args.parts[0]);
    return at === undefined ? null : names(at);
  }
  if (framework !== "mcp-handler") {
    const at = code.groups.get(args.parts[0] ?? -1)?.entries.get("name");
    return at === undefined ? null : names(at);
  }
  for (const part of args.parts) {
    const info = code.groups.get(part)?.entries.get("serverInfo");
    const at = code.groups.get(info ?? -1)?.entries.get("name");
    if (at !== undefined) return names(at);
  }
  return null;
}

/** Whether the first argument of a Python call is a keyword argument. */
function isKeyword(code: Code, args: Group): boolean {
  return /^\w+ ?=(?!=)/.test(code.skeleton.slice(args.parts[0], (args.parts[0] ?? 0) + 210));
}

// — Tools ————————————————————————————————————————————————————————————————————————

const TS_REGISTER =
  /(?:\. ?(registerTool|addTool|tool)|\bregisterAppTool) ?(?:<[^()]{0,200}>)? ?\(/g;

function typescriptRegistrations(
  code: Code,
  names: NameReader,
  holdsTools: boolean,
): Registration[] {
  const out: Registration[] = [];
  for (const match of code.skeleton.matchAll(TS_REGISTER)) {
    const method = match[1];
    const receiver = method ? nameBefore(code.skeleton, match.index).name : null;
    // `.tool(` and `.addTool(` are common names: only on a server, or in a server's code.
    if (method && method !== "registerTool" && !holdsTools && !/server|mcp/i.test(receiver ?? "")) {
      continue;
    }
    const args = code.groups.get(match.index + match[0].length - 1);
    // `registerAppTool(server, "name", …)`.
    const first = args?.parts[method ? 0 : 1];
    if (first === undefined) continue;
    const object = code.groups.get(first);
    const at = object?.kind === "{" ? object.entries.get("name") : first;
    out.push({ name: at === undefined ? null : names(at), receiver });
  }
  return [...out, ...mastraTools(code)];
}

/** The tools of `new MCPServer({ tools: { weatherTool, daily: forecast } })`: its keys. */
function mastraTools(code: Code): Registration[] {
  const match = /\bnew MCPServer ?\(/.exec(code.skeleton);
  const args = match ? code.groups.get(match.index + match[0].length - 1) : undefined;
  const options = code.groups.get(args?.parts[0] ?? -1);
  const tools = code.groups.get(options?.entries.get("tools") ?? -1);
  if (!tools) return [];
  const named = [...tools.entries.keys()].map((text) => ({ name: { text }, receiver: null }));
  const spread = tools.parts.some((at) => code.skeleton.startsWith("...", at));
  return spread ? [...named, { name: null, receiver: null }] : named;
}

function definitions(code: Code, names: NameReader): NameRef[] {
  return [...code.groups.values()].flatMap((group) => {
    if (group.kind !== "{" || !group.entries.has("description")) return [];
    if (!TOOL_PARTS.some((part) => group.entries.has(part))) return [];
    return definedName(group, names) ?? [];
  });
}

const PY_DECORATOR = /(?:^|\n)@([\w.]+)\.tool\b ?(\()?/g;

function pythonRegistrations(code: Code, names: NameReader): Registration[] {
  const { skeleton, groups } = code;
  const out: Registration[] = [];
  for (const match of skeleton.matchAll(PY_DECORATOR)) {
    const end = match.index + match[0].length;
    const args = match[2] ? groups.get(end - 1) : undefined;
    const after = args?.close ?? end;
    const named =
      args?.entries.get("name") ?? (args && !isKeyword(code, args) ? args.parts[0] : undefined);
    // Other decorators can stand between the tool's and its function.
    const def = /\bdef (\w+) ?\(/.exec(skeleton.slice(after, after + REACH))?.[1];
    const name = named === undefined ? (def ? { text: def } : null) : names(named);
    out.push({ name, receiver: match[1] });
  }
  for (const match of skeleton.matchAll(/\.add_tool ?\(/g)) {
    const args = groups.get(match.index + match[0].length - 1);
    const at = args?.entries.get("name");
    const added = args
      ? /^\w+(?= ?[,)])/.exec(skeleton.slice(args.parts[0], (args.parts[0] ?? 0) + 210))?.[0]
      : undefined;
    out.push({
      name: at === undefined ? (added ? { text: added } : null) : names(at),
      receiver: nameBefore(skeleton, match.index).name,
    });
  }
  return out;
}

/** `Tool(name="…", description="…", inputSchema=…)` of `mcp.types`. */
function pythonDefinitions(code: Code, names: NameReader): NameRef[] {
  return [...code.skeleton.matchAll(/(?<!\w)Tool ?\(/g)].flatMap((match) => {
    const args = code.groups.get(match.index + match[0].length - 1);
    return args ? (definedName(args, names) ?? []) : [];
  });
}

function definedName(group: Group, names: NameReader): NameRef {
  for (const key of NAME_KEYS) {
    const at = group.entries.get(key);
    const name = at === undefined ? null : names(at);
    if (name && (!("text" in name) || TOOL_NAME.test(name.text))) return name;
  }
  return null;
}

function transportOptions(code: Code): string[] {
  return [...code.skeleton.matchAll(/\b(?:transport|transportType) ?[:=] ?(?=["'])/g)].flatMap(
    (match) => code.stringAt(match.index + match[0].length) ?? [],
  );
}

// — Imports ——————————————————————————————————————————————————————————————————————

/** A name a file imports: `McpServer` from its module, under the file's own name for it. */
type Binding = { module: string; exported: string; local: string };

const IDENTIFIER = /^[A-Za-z_$][\w$.]*$/;
const PY_FROM = /(?:^|\n)from ([\w.]+) import (\([^)]{0,4000}\)|[^\n]{1,4000})/g;
const PY_IMPORT = /(?:^|\n)import ([\w.]+)(?: as (\w+))?/g;

function bindingsOf(code: Code): Binding[] {
  return (code.python ? pythonBindings(code) : typescriptBindings(code)).filter(
    (binding) => binding.local === "" || IDENTIFIER.test(binding.local),
  );
}

function pythonBindings({ skeleton }: Code): Binding[] {
  const out: Binding[] = [];
  for (const [, module, names] of skeleton.matchAll(PY_FROM)) {
    for (const [exported, local] of namesIn(names.replace(/[()]/g, ""), " as ")) {
      out.push({ module, exported, local });
    }
  }
  for (const [, module, alias] of skeleton.matchAll(PY_IMPORT)) {
    out.push({ module, exported: "*", local: alias ?? module });
  }
  return out;
}

function typescriptBindings(code: Code): Binding[] {
  const { skeleton } = code;
  const out: Binding[] = [];
  for (const match of skeleton.matchAll(/\bfrom ?(?=["'])/g)) {
    const module = code.stringAt(match.index + match[0].length);
    const before = skeleton.slice(Math.max(0, match.index - REACH), match.index);
    const start = before.lastIndexOf("import");
    if (!module || start < 0) continue;
    const clause = before.slice(start + "import".length).trim();
    // `import type` builds nothing, but it says that the file holds code of the module.
    if (/^type\b/.test(clause)) out.push({ module, exported: "type", local: "" });
    else out.push(...clauseBindings(module, clause, " as "));
  }
  for (const match of skeleton.matchAll(/\b(?:require|import) ?\( ?(?=["'])/g)) {
    const module = code.stringAt(match.index + match[0].length);
    if (!module) continue;
    const before = skeleton
      .slice(Math.max(0, match.index - REACH), match.index)
      .trimEnd()
      .replace(/ ?\bawait$/, "")
      .trimEnd();
    if (!before.endsWith("=")) continue;
    const target = before.slice(0, -1).trimEnd();
    const braces = target.endsWith("}") ? target.slice(target.lastIndexOf("{")) : null;
    const whole = braces ? null : nameBefore(target, target.length).name;
    if (braces) out.push(...clauseBindings(module, braces, ":"));
    else if (whole) out.push({ module, exported: "*", local: whole });
  }
  return out;
}

/** The names of `Default, { A, type B, C as D }` or `* as ns`. */
function clauseBindings(module: string, clause: string, alias: string): Binding[] {
  const open = clause.indexOf("{");
  const close = clause.indexOf("}", open);
  const inside = open < 0 || close < 0 ? "" : clause.slice(open + 1, close);
  const named = namesIn(inside, alias).map(([exported, local]) =>
    // `type McpServer` in the braces is a type: it builds nothing.
    /^type /.test(exported) ? { module, exported: "type", local: "" } : { module, exported, local },
  );
  const rest = open < 0 ? clause : clause.slice(0, open);
  const others = rest
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) =>
      part.startsWith("* as ")
        ? { module, exported: "*", local: part.slice(5) }
        : { module, exported: "default", local: part },
    );
  return [...named, ...others];
}

/** `A, B as C` as pairs: the exported name and the local one. */
function namesIn(list: string, alias: string): [string, string][] {
  return list
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => {
      const at = name.indexOf(alias);
      if (at < 0) return [name, name];
      return [name.slice(0, at).trim(), name.slice(at + alias.length).trim()];
    });
}

/** The imports of a file as a source with nothing else, for `localImports`. */
function importLines(code: Code, bindings: readonly Binding[]): string {
  if (code.python) {
    return bindings
      .filter((binding) => /^\.{0,20}[\w.]{0,300}$/.test(binding.module))
      .map(({ module, exported }) =>
        exported === "*" ? `import ${module}` : `from ${module} import ${exported}`,
      )
      .join("\n");
  }
  const specifiers = new Set<string>();
  // Also `import "./tools"` and `export * from "./tools"`, which bind no name.
  for (const match of code.skeleton.matchAll(/\b(?:from|import|require) ?\(? ?(?=["'])/g)) {
    const specifier = code.stringAt(match.index + match[0].length);
    if (specifier && specifier.length <= 500 && !/["'\n]/.test(specifier))
      specifiers.add(specifier);
  }
  return [...specifiers].map((specifier) => `import "${specifier}";`).join("\n");
}

/** The package name of a manifest without its scope, or null. */
function packageNameOf(path: string, text: string): string | null {
  let name: unknown = null;
  if (basename(path) === "package.json") {
    try {
      name = (JSON.parse(text) as { name?: unknown } | null)?.name;
    } catch {
      return null;
    }
  } else if (basename(path) === "pyproject.toml") {
    name = PACKAGE_NAME.exec(text)?.[1];
  }
  if (typeof name !== "string" || !name) return null;
  return cutText(storable(name.slice(name.lastIndexOf("/") + 1)), MAX_NAME);
}
