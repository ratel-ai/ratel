import type { Language } from "./frameworks";
import { TS_SPECIFIER } from "./frameworks";
import { dirname } from "./paths";

/**
 * The files of the repository that a source imports (no I/O): relative imports, the `@/` and `~/`
 * aliases of a TypeScript project (its `src/` folder, else its folder), and a Python module of the
 * project. A package import (`ai`, `openai`) is no file of the repository: it is left out. The
 * agent's model, prompts and tools often sit in these files, not in its entry point.
 */

const TS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

/** The repository paths that `source` (at `path`, in the project at `folder`) imports, in order. */
export function localImports(
  input: { path: string; source: string; folder: string; language: Language },
  files: ReadonlySet<string>,
): string[] {
  const { path, source, folder, language } = input;
  const found =
    language === "python"
      ? pythonModules(source).flatMap((module) => pythonCandidates(module, path, folder))
      : [...source.matchAll(TS_SPECIFIER)].flatMap((match) => tsCandidates(match[1], path, folder));
  const out: string[] = [];
  for (const options of found) {
    const hit = options.find((option) => files.has(option));
    if (hit && hit !== path && !out.includes(hit)) out.push(hit);
  }
  return out;
}

/** The paths a TypeScript specifier can be, in the order the resolver tries them. */
function tsCandidates(specifier: string, from: string, folder: string): string[][] {
  const bases = specifier.startsWith(".")
    ? [join(dirname(from), specifier)]
    : /^[@~]\//.test(specifier)
      ? [join(folder, `src/${specifier.slice(2)}`), join(folder, specifier.slice(2))]
      : [];
  return bases.map((base) => {
    const bare = base.replace(/\.(js|jsx|mjs|cjs)$/, "");
    return [
      base,
      ...TS_EXTENSIONS.map((ext) => `${bare}${ext}`),
      ...TS_EXTENSIONS.map((ext) => `${bare}/index${ext}`),
    ];
  });
}

/** The modules a Python source imports: `.prompts`, `..tools.search`, `support.db`. */
function pythonModules(source: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(/^\s*from\s+(\.*[\w.]*)\s+import\s+([^\n#]+)/gm)) {
    const [module, names] = [match[1], match[2]];
    out.push(module);
    // `from . import prompts` imports the module `prompts` of the package.
    if (/^\.+$/.test(module)) {
      for (const name of names.replace(/[()]/g, "").split(",")) {
        const bare = name.trim().split(/\s+/)[0];
        if (bare) out.push(`${module}${bare}`);
      }
    }
  }
  for (const match of source.matchAll(/^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/gm)) {
    out.push(...match[1].split(",").map((name) => name.trim()));
  }
  return out;
}

function pythonCandidates(module: string, from: string, folder: string): string[][] {
  const dots = /^\.*/.exec(module)?.[0].length ?? 0;
  const rest = module.slice(dots).replaceAll(".", "/");
  let bases: string[];
  if (dots > 0) {
    let base = dirname(from);
    for (let i = 1; i < dots; i++) base = dirname(base);
    bases = [join(base, rest)];
  } else {
    bases = [join(folder, rest), join(folder, `src/${rest}`)];
  }
  return bases.map((base) => [`${base}.py`, `${base}/__init__.py`]);
}

/** `a/b` + `../c` is `a/c`; `""` is the root. */
function join(base: string, relative: string): string {
  const parts = base ? base.split("/") : [];
  for (const part of relative.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}
