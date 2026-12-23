import { ownerOf, projectsOf, type TreeFile } from "../../code-agents/domain/candidates";
import type { Language } from "../../code-agents/domain/frameworks";
import { localImports } from "../../code-agents/domain/imports";
import { basename, isFixturePath, isSecretPath } from "../../code-agents/domain/paths";
import { type Code, type Group, readCode, skipSpace } from "./code";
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

export type ServerTool = { name: string; description: string | null };

/** A name as the code writes it: the text, or the constant that holds it. */
type NameRef = { text: string } | { constant: string } | null;

export type Registration = { name: NameRef; description: string | null; receiver: string | null };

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
  /** The tools it registers on a server; a name of null is one that the code computes. */
  registered: Registration[];
  /** Objects that look like a tool: a name, a description, and a schema or a handler. */
  defined: { name: NameRef; description: string | null }[];
  transports: Transport[];
  /** The files of the repository it imports. */
  imports: string[];
  /** The short string constants it declares, by name. */
  constants: ReadonlyMap<string, string>;
};

/** What a search over the sources found: a digest per file, and the name of each project. */
export type SourceDigests = {
  files: ReadonlyMap<string, FileDigest>;
  /** The package name of each manifest, by the manifest's path. */
  packageNames: ReadonlyMap<string, string>;
};

/** A tool name of a definition: one word, as MCP names a tool. */
const TOOL_NAME = /^[A-Za-z][\w./-]{0,127}$/;
/** The words that can say something about a server: a file with none of them is not parsed. */
const WORTH_PARSING =
  /McpServer|MCPServer|FastMCP|createMcpHandler|mcp\.server|modelcontextprotocol|registerTool|registerAppTool|addTool|add_tool|\.tool\b|\bTool\(|\bdescription\b|\btransport|streamable|_app\b/;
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
const MAX_DESCRIPTION = 500;
const PACKAGE_NAME = /^\s*name\s*=\s*["']([^"'\n]+)["']/m;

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
      const { language, folder } = project;
      const imports = localImports({ path, source: text, folder, language }, tree);
      digests.set(path, digestSource(path, text, language, imports));
    },
    result: () => ({ files: digests, packageNames }),
  };
}

export function digestSource(
  path: string,
  text: string,
  language: Language,
  imports: string[] = [],
): FileDigest {
  const digest: FileDigest = {
    path,
    language,
    server: null,
    registered: [],
    defined: [],
    transports: [],
    imports,
    constants: constantsOf(text, language),
  };
  if (!WORTH_PARSING.test(text)) return digest;
  const code = readCode(path, text);
  const bindings = bindingsOf(code);
  digest.server = serverOf(code, language, bindings);
  const holdsTools =
    digest.server !== null || bindings.some((binding) => isServerModule(language, binding.module));
  digest.registered = code.python
    ? pythonRegistrations(code)
    : typescriptRegistrations(code, holdsTools);
  digest.defined = code.python ? pythonDefinitions(code) : typescriptDefinitions(code);
  digest.transports = transportsOf(code.skeleton, transportOptions(code));
  return digest;
}

// — Servers —————————————————————————————————————————————————————————————————————

/** A name a file imports: `McpServer` from its module, under the file's own name for it. */
type Binding = { module: string; exported: string; local: string };

function serverOf(
  code: Code,
  language: Language,
  bindings: readonly Binding[],
): FileDigest["server"] {
  for (const rule of SERVER_RULES) {
    if (rule.language !== language) continue;
    for (const binding of bindings) {
      if (!rule.module.test(binding.module)) continue;
      const names =
        binding.exported === "*"
          ? rule.exports.map((name) => `${binding.local}.${name}`)
          : rule.exports.includes(binding.exported)
            ? [binding.local]
            : [];
      for (const name of names) {
        const built = builtBy(code, name, rule.build);
        if (!built) continue;
        const { group, before, factory } = built;
        return {
          framework: rule.id,
          name: serverName(code, group, rule.id),
          variable: /([\w$.]+)\s*(?::[^=;\n]+)?=\s*$/.exec(before)?.[1] ?? null,
          // A low-level `Server` answers `tools/list` by itself; `from_openapi` reads a schema.
          dynamic: binding.exported === "Server" || factory,
        };
      }
    }
  }
  return null;
}

/** The first call that builds `name`, with its arguments and the code before it. */
function builtBy(
  code: Code,
  name: string,
  build: "new" | "call",
): { group: Group; before: string; factory: boolean } | null {
  const escaped = name.replace(/[$.]/g, "\\$&");
  const pattern =
    build === "new"
      ? new RegExp(`\\bnew\\s+${escaped}\\s*(?:<[^()]*>)?\\s*\\(`, "g")
      : new RegExp(`(?<![\\w$.])${escaped}(\\.(?:from_|as_)\\w+)?\\s*\\(`, "g");
  for (const match of code.skeleton.matchAll(pattern)) {
    const before = code.skeleton.slice(Math.max(0, match.index - 200), match.index);
    // `class Mine(FastMCP(…))` and `def FastMCP(` build nothing.
    if (/\b(def|class|function)\s+$/.test(before)) continue;
    const group = code.groups.get(match.index + match[0].length - 1);
    if (group) return { group, before, factory: Boolean(match[1]) };
  }
  return null;
}

function serverName(code: Code, args: Group, framework: ServerFramework): NameRef {
  if (code.python) {
    const at = args.entries.get("name") ?? args.parts[0];
    // The first argument of a factory is the app or the schema, not a name.
    return at === undefined || (at === args.parts[0] && isKeyword(code, args))
      ? null
      : ref(code, at);
  }
  const options =
    framework === "mcp-handler"
      ? groupsIn(code, args).find((group) => group.entries.has("serverInfo"))
      : code.groups.get(args.parts[0] ?? -1);
  const at = options?.entries.get(framework === "mcp-handler" ? "serverInfo" : "name");
  if (at === undefined) return null;
  if (framework !== "mcp-handler") return ref(code, at);
  const name = code.groups.get(at)?.entries.get("name");
  return name === undefined ? null : ref(code, name);
}

/** Whether the first argument of a Python call is a keyword argument. */
function isKeyword(code: Code, args: Group): boolean {
  return /^\w+\s*=(?!=)/.test(code.skeleton.slice(args.parts[0], args.parts[0] + 100));
}

// — Tools ————————————————————————————————————————————————————————————————————————

const TS_REGISTER =
  /(?:([\w$]+)\s*\.\s*(registerTool|addTool|tool)|\b(registerAppTool))\s*(?:<[^()]*>)?\s*\(/g;

function typescriptRegistrations(code: Code, holdsTools: boolean): Registration[] {
  const out: Registration[] = [];
  for (const match of code.skeleton.matchAll(TS_REGISTER)) {
    const [, receiver = null, method] = match;
    // `.tool(` is a common name: only on a server's code.
    if (method === "tool" && !holdsTools && !/server|mcp/i.test(receiver ?? "")) continue;
    if (method === "addTool" && !holdsTools && !/server|mcp/i.test(receiver ?? "")) continue;
    const args = code.groups.get(match.index + match[0].length - 1);
    const first = args?.parts[match[3] ? 1 : 0];
    if (!args || first === undefined) continue;
    const object = code.groups.get(first);
    if (object?.kind === "{") {
      const name = object.entries.get("name");
      out.push({
        name: name === undefined ? null : ref(code, name),
        description: textAt(code, object.entries.get("description")),
        receiver,
      });
      continue;
    }
    const second = args.parts[match[3] ? 2 : 1];
    const config = second === undefined ? undefined : code.groups.get(second);
    out.push({
      name: ref(code, first),
      description: config ? textAt(code, config.entries.get("description")) : textAt(code, second),
      receiver,
    });
  }
  return [...out, ...mastraTools(code)];
}

/** The tools of `new MCPServer({ tools: { weatherTool, daily: forecast } })`: its keys. */
function mastraTools(code: Code): Registration[] {
  const match = /\bnew\s+MCPServer\s*\(/.exec(code.skeleton);
  const args = match ? code.groups.get(match.index + match[0].length - 1) : undefined;
  const options = code.groups.get(args?.parts[0] ?? -1);
  const tools = code.groups.get(options?.entries.get("tools") ?? -1);
  if (!tools) return [];
  const named = [...tools.entries.keys()].map((text) => ({
    name: { text },
    description: null,
    receiver: null,
  }));
  const spread = tools.parts.some((at) => code.skeleton.startsWith("...", at));
  return spread ? [...named, { name: null, description: null, receiver: null }] : named;
}

function typescriptDefinitions(code: Code): FileDigest["defined"] {
  const out: FileDigest["defined"] = [];
  for (const group of code.groups.values()) {
    if (group.kind !== "{" || !group.entries.has("description")) continue;
    if (!TOOL_PARTS.some((part) => group.entries.has(part))) continue;
    const name = definedName(code, group);
    if (name) out.push({ name, description: textAt(code, group.entries.get("description")) });
  }
  return out;
}

const PY_DECORATOR = /^[ \t]*@([\w.]+)\.tool\b[ \t]*(\()?/gm;
const PY_ADD = /([\w.]+)\.add_tool\s*\(/g;

function pythonRegistrations(code: Code): Registration[] {
  const out: Registration[] = [];
  for (const match of code.skeleton.matchAll(PY_DECORATOR)) {
    const end = match.index + match[0].length;
    const args = match[2] ? code.groups.get(end - 1) : undefined;
    const def = /(?:async\s+)?def\s+(\w+)\s*(?=\()/.exec(code.skeleton.slice(args?.close ?? end));
    const named =
      args?.entries.get("name") ?? (args && !isKeyword(code, args) ? args.parts[0] : undefined);
    const name = named === undefined ? null : ref(code, named);
    out.push({
      name: name ?? (def ? { text: def[1] } : null),
      description:
        textAt(code, args?.entries.get("description")) ??
        (def ? docstring(code, (args?.close ?? end) + def.index + def[0].length) : null),
      receiver: match[1],
    });
  }
  for (const match of code.skeleton.matchAll(PY_ADD)) {
    const args = code.groups.get(match.index + match[0].length - 1);
    const at = args?.entries.get("name");
    const added = args ? /^\w+(?=\s*[,)])/.exec(code.skeleton.slice(args.parts[0]))?.[0] : null;
    out.push({
      name: at === undefined ? (added ? { text: added } : null) : ref(code, at),
      description: textAt(code, args?.entries.get("description")),
      receiver: match[1],
    });
  }
  return out;
}

/** The docstring of the function whose parameters open at `open`. */
function docstring(code: Code, open: number): string | null {
  const params = code.groups.get(open);
  if (!params) return null;
  const body = /^[^:\n]*:\s*(?=["'])/.exec(code.skeleton.slice(params.close + 1));
  return body ? textAt(code, params.close + 1 + body[0].length) : null;
}

/** `Tool(name="…", description="…", inputSchema=…)` of `mcp.types`. */
function pythonDefinitions(code: Code): FileDigest["defined"] {
  const out: FileDigest["defined"] = [];
  for (const match of code.skeleton.matchAll(/(?<![\w])Tool\s*\(/g)) {
    const args = code.groups.get(match.index + match[0].length - 1);
    const name = args ? definedName(code, args) : null;
    if (args && name)
      out.push({ name, description: textAt(code, args.entries.get("description")) });
  }
  return out;
}

function definedName(code: Code, group: Group): NameRef {
  for (const key of NAME_KEYS) {
    const at = group.entries.get(key);
    const name = at === undefined ? null : ref(code, at);
    if (name && (!("text" in name) || TOOL_NAME.test(name.text))) return name;
  }
  return null;
}

// — Helpers ——————————————————————————————————————————————————————————————————————

/** The name written at an offset: a string, or a constant that is the whole value. */
function ref(code: Code, at: number): NameRef {
  const text = code.stringAt(at);
  if (text !== null) return { text };
  const constant = /^([A-Za-z_$][\w$]*)\s*(?=[,)}\n]|as\b)/.exec(code.skeleton.slice(at, at + 200));
  return constant ? { constant: constant[1] } : null;
}

function textAt(code: Code, at: number | undefined): string | null {
  const text = at === undefined ? null : code.stringAt(at);
  return text?.trim() ? text.trim().replace(/\s+/g, " ").slice(0, MAX_DESCRIPTION) : null;
}

function groupsIn(code: Code, outer: Group): Group[] {
  return [...code.groups.values()].filter((g) => g.open > outer.open && g.close < outer.close);
}

function transportOptions(code: Code): string[] {
  return [...code.skeleton.matchAll(/\b(?:transport|transportType)\s*[:=]\s*(?=["'])/g)].flatMap(
    (match) => code.stringAt(match.index + match[0].length) ?? [],
  );
}

const TS_IMPORT = /\bimport\s+(?!type\b)([\w$*{},\s]+?)\s+from\s*(?=["'])/g;
const TS_REQUIRE =
  /\b(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*(?=["'])/g;
const TS_TYPE_IMPORT = /\bimport\s+type\s+[\w$*{},\s]+?\s+from\s*(?=["'])/g;
const PY_FROM = /^[ \t]*from[ \t]+([\w.]+)[ \t]+import[ \t]+(\([^)]*\)|[^\n]+)/gm;
const PY_IMPORT = /^[ \t]*import[ \t]+([\w.]+)(?:[ \t]+as[ \t]+(\w+))?/gm;

function bindingsOf(code: Code): Binding[] {
  const out: Binding[] = [];
  if (code.python) {
    for (const [, module, names] of code.skeleton.matchAll(PY_FROM)) {
      for (const [exported, local] of namesIn(names.replace(/[()]/g, ""), /\s+as\s+/)) {
        out.push({ module, exported, local });
      }
    }
    for (const [, module, alias] of code.skeleton.matchAll(PY_IMPORT)) {
      out.push({ module, exported: "*", local: alias ?? module });
    }
    return out;
  }
  const add = (clause: string, at: number, alias: RegExp) => {
    const module = code.stringAt(skipSpace(code.skeleton, at));
    if (!module) return;
    const braces = /\{([^}]*)\}/.exec(clause);
    for (const [exported, local] of namesIn(braces?.[1] ?? "", alias)) {
      // `type McpServer` in the braces is a type: it builds nothing.
      if (!/^type\s/.test(exported)) out.push({ module, exported, local });
      else out.push({ module, exported: "type", local });
    }
    const rest = clause.replace(/\{[^}]*\}/, "").split(",");
    for (const part of rest.map((one) => one.trim()).filter(Boolean)) {
      const star = /^\*\s+as\s+([\w$]+)$/.exec(part);
      out.push({ module, exported: star ? "*" : "default", local: star?.[1] ?? part });
    }
  };
  for (const match of code.skeleton.matchAll(TS_IMPORT)) {
    add(match[1], match.index + match[0].length, /\s+as\s+/);
  }
  for (const match of code.skeleton.matchAll(TS_REQUIRE)) {
    const whole = !match[1].startsWith("{");
    add(whole ? `* as ${match[1]}` : match[1], match.index + match[0].length, /\s*:\s*/);
  }
  for (const match of code.skeleton.matchAll(TS_TYPE_IMPORT)) {
    const module = code.stringAt(match.index + match[0].length);
    if (module) out.push({ module, exported: "type", local: "" });
  }
  return out;
}

/** `A, B as C` as pairs: the exported name and the local one. */
function namesIn(list: string, alias: RegExp): [string, string][] {
  return list
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => {
      const [exported, local] = name.split(alias);
      return [exported.trim(), (local ?? exported).trim()];
    });
}

const TS_CONSTANT =
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*(["'`])([^"'`\n$\\]+)\2/g;
const PY_CONSTANT = /^([A-Za-z_]\w*)\s*(?::[^=\n]+)?=\s*(["'])([^"'\n\\]+)\2/gm;

function constantsOf(text: string, language: Language): Map<string, string> {
  const out = new Map<string, string>();
  for (const match of text.matchAll(language === "python" ? PY_CONSTANT : TS_CONSTANT)) {
    if (match[3].length <= MAX_CONSTANT) out.set(copy(match[1]), copy(match[3]));
  }
  return out;
}

/** A string of its own: a slice would keep the whole source text in memory. */
function copy(text: string): string {
  return Buffer.from(text, "utf8").toString("utf8");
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
  return typeof name === "string" && name ? copy(name.slice(name.lastIndexOf("/") + 1)) : null;
}
