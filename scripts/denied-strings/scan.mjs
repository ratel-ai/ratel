// The matcher of the denied-strings check. Pure: text, diffs and patterns in, findings out.
// A finding says where a string is, and which line of which list it matches. It never carries the
// matched text, so a report can go to a public log.
//
// A list is a text of sections, one entry per line, `#` for a comment:
//   [names]  one word of letters and digits. Matches as a whole word, in every text.
//   [code]   a regular expression. Matches the lines of application code only.
//   [paths]  a regular expression. Matches file paths only.

// Where the [code] entries apply.
const CODE = /^(web|mcp-apps)\//;
const HIDDEN = "(hidden path)";
const SCOPES = ["names", "code", "paths"];

/**
 * `[{ scope, regex, entry, list }]` from the text of a list. `entry` is the 1-based line and
 * `list` is the name of the list in a report. With `defaultScope`, an entry above the first
 * section is in that section.
 */
export function parsePatterns(text, { list = "tracked", defaultScope = null } = {}) {
  const patterns = [];
  let scope = defaultScope;
  text.split(/\r?\n/).forEach((raw, i) => {
    const value = raw.trim();
    const entry = i + 1;
    if (!value || value.startsWith("#")) return;
    if (SCOPES.some((s) => value === `[${s}]`)) {
      scope = value.slice(1, -1);
      return;
    }
    // The errors name the line only: the value can be private.
    const refuse = (why) => new Error(`${list} list line ${entry}: ${why}`);
    if (scope === null) throw refuse("no section above this entry");
    if (scope === "names" && !/^[a-z0-9]+$/i.test(value)) {
      throw refuse("a name must be one word of letters and digits");
    }
    const source = scope === "names" ? `(?<![a-z0-9])${value}(?![a-z0-9])` : value;
    let regex;
    try {
      regex = new RegExp(source, "i");
    } catch {
      throw refuse("not a valid regular expression");
    }
    patterns.push({ scope, entry, list, regex });
  });
  return patterns;
}

/**
 * Every match in a text. With an application `path` the [code] entries apply too. With
 * `where: "path"` the text is a file path and the [paths] entries apply too.
 */
export function scanText(text, patterns, { path = null, where = "text" } = {}) {
  const applied = patterns.filter(
    (p) =>
      p.scope === "names" ||
      (p.scope === "code" && path !== null && CODE.test(path)) ||
      (p.scope === "paths" && where === "path"),
  );
  const hits = [];
  text.split(/\r?\n/).forEach((line, i) => {
    for (const p of applied) {
      if (!p.regex.test(line)) continue;
      const shown = path === null ? null : shownPath(path, patterns);
      hits.push({ where, path: shown, line: i + 1, entry: p.entry, list: p.list });
    }
  });
  return hits;
}

/** Every match that a git diff (no renames, a/ and b/ prefixes) adds: file paths and lines. */
export function scanDiff(diff, patterns) {
  const hits = [];
  let path = null;
  let line = 0;
  let inHunk = false;
  let pathPending = false;
  const flushPath = () => {
    if (pathPending) {
      const shown = shownPath(path, patterns);
      hits.push(
        ...scanText(path, patterns, { where: "path" }).map((h) => ({ ...h, path: shown })),
      );
    }
    pathPending = false;
  };
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      flushPath();
      path = diffPath(raw);
      inHunk = false;
      pathPending = true;
    } else if (raw.startsWith("@@ ")) {
      line = Number(/\+(\d+)/.exec(raw)[1]);
      inHunk = true;
    } else if (!inHunk) {
      if (raw.startsWith("deleted file mode ")) pathPending = false;
    } else if (raw.startsWith("+")) {
      const found = scanText(raw.slice(1), patterns, { path, where: "line" });
      hits.push(...found.map((h) => ({ ...h, line })));
      line += 1;
    } else if (raw.startsWith(" ")) {
      line += 1;
    }
  }
  flushPath();
  return hits;
}

/** A path safe to print: a path that holds a name is hidden. */
export function shownPath(path, patterns) {
  return scanText(path, patterns).length > 0 ? HIDDEN : path;
}

/** One line for a report. */
export function describeFinding(hit) {
  return `${hit.source ? `${hit.source}: ` : ""}${place(hit)} matches the ${hit.list} list, line ${hit.entry}`;
}

function place(hit) {
  if (hit.where === "line") return `${hit.path}:${hit.line}`;
  if (hit.where === "path") return hit.path === HIDDEN ? "a file path" : `the path ${hit.path}`;
  return ONE_LINE.has(hit.where) ? hit.where : `${hit.where}, line ${hit.line}`;
}

// Texts of one line: the line number says nothing.
const ONE_LINE = new Set(["PR title", "head branch name"]);

/** Without renames both halves of the header are the same path. An escape in a quoted path becomes a space. */
function diffPath(header) {
  const rest = header.slice("diff --git ".length);
  const half = rest.slice((rest.length + 1) / 2);
  if (!half.startsWith('"')) return half.replace(/^b\//, "");
  return half.slice(3, -1).replace(/\\([0-7]{3}|.)/g, " ");
}
