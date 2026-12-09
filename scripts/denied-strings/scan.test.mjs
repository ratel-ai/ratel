import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeFinding, parsePatterns, scanDiff, scanText, shownPath } from "./scan.mjs";

const patterns = parsePatterns(`# a comment
[code]
\\bacmepay\\b

[names]
zebracorp

[paths]
^private/
`);

const diffOf = (path, start, ...lines) =>
  [
    `diff --git a/${path} b/${path}`,
    "index 1111111..2222222 100644",
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -0,0 +${start},${lines.length} @@`,
    ...lines,
    "",
  ].join("\n");

describe("patterns", () => {
  it("knows an entry by its line in the list, and by its list", () => {
    assert.deepEqual(
      patterns.map((p) => [p.scope, p.entry, p.list]),
      [
        ["code", 3, "tracked"],
        ["names", 6, "tracked"],
        ["paths", 9, "tracked"],
      ],
    );
    assert.equal(parsePatterns("[names]\nfoo\n", { list: "secret" })[0].list, "secret");
  });

  it("reads an empty list as no pattern", () => {
    assert.deepEqual(parsePatterns("# nothing yet\n[names]\n\n[paths]\n"), []);
  });

  it("refuses an entry outside a section, unless the list has a default section", () => {
    assert.throws(() => parsePatterns("foo\n[names]\nbar\n"), /line 1/);
    const [p] = parsePatterns("zebracorp\n", { defaultScope: "names" });
    assert.deepEqual([p.scope, p.entry], ["names", 1]);
  });

  it("refuses a name that is not one whole word", () => {
    assert.throws(() => parsePatterns("[names]\nzebra corp\n"), /line 2/);
  });

  it("names the line of a broken entry, never its value", () => {
    for (const text of ["[names]\nzebra corp\n", "[code]\nzebra(corp\n", "zebracorp\n"]) {
      assert.throws(
        () => parsePatterns(text, { list: "secret" }),
        (error) => /secret list line \d/.test(error.message) && !/zebra/i.test(error.message),
      );
    }
  });
});

describe("scanText", () => {
  it("finds a name as a whole word, case-insensitively, and says where, never what", () => {
    const hits = scanText("one\nthe ZebraCorp-replay\nzebracorps", patterns);
    assert.deepEqual(
      hits.map(({ line, entry }) => ({ line, entry })),
      [{ line: 2, entry: 6 }],
    );
    assert.doesNotMatch(JSON.stringify(hits), /zebra/i);
  });

  it("treats an underscore as a word break", () => {
    assert.equal(scanText("ZEBRACORP_KEY", patterns).length, 1);
  });

  it("leaves the code entries to application code", () => {
    assert.equal(scanText("acmepay", patterns).length, 0);
    assert.equal(scanText("acmepay", patterns, { path: "docs/a.md" }).length, 0);
    assert.equal(scanText("acmepay", patterns, { path: "web/src/a.ts" }).length, 1);
    assert.equal(scanText("acmepay", patterns, { path: "mcp-apps/a.ts" }).length, 1);
  });

  it("leaves the path entries to file paths", () => {
    assert.equal(scanText("private/notes.md", patterns).length, 0);
    assert.equal(scanText("private/notes.md", patterns, { path: "web/a.ts" }).length, 0);
    assert.equal(scanText("private/notes.md", patterns, { where: "path" }).length, 1);
  });
});

describe("scanDiff", () => {
  it("reports an added line at its line in the new file", () => {
    const [hit, ...rest] = scanDiff(diffOf("docs/a.md", 41, "+fine", "+by zebracorp"), patterns);
    assert.equal(rest.length, 0);
    assert.deepEqual([hit.where, hit.path, hit.line, hit.entry], ["line", "docs/a.md", 42, 6]);
  });

  it("ignores removed lines", () => {
    assert.deepEqual(scanDiff(diffOf("a.md", 1, "-by zebracorp", "+by them"), patterns), []);
  });

  it("reads added lines that look like diff headers", () => {
    const hits = scanDiff(diffOf("a.md", 1, "+++ b/zebracorp", "+diff --git zebracorp"), patterns);
    assert.deepEqual(
      hits.map((h) => [h.where, h.line]),
      [
        ["line", 1],
        ["line", 2],
      ],
    );
  });

  it("reports a file path that holds a name, hidden, even when the file adds no line", () => {
    const empty = "diff --git a/seed/zebracorp.bin b/seed/zebracorp.bin\nnew file mode 100644\n";
    const [hit] = scanDiff(empty, patterns);
    assert.deepEqual([hit.where, hit.path], ["path", "(hidden path)"]);
  });

  it("reports a file path that matches a path entry, and shows it", () => {
    const [hit, ...rest] = scanDiff(diffOf("private/notes.md", 1, "+fine"), patterns);
    assert.equal(rest.length, 0);
    assert.deepEqual([hit.where, hit.path, hit.entry], ["path", "private/notes.md", 9]);
  });

  it("does not report the path of a deleted file", () => {
    const gone = "diff --git a/zebracorp.md b/zebracorp.md\ndeleted file mode 100644\n";
    assert.deepEqual(scanDiff(gone, patterns), []);
  });

  it("reads a quoted path", () => {
    const quoted = 'diff --git "a/x\\tzebracorp" "b/x\\tzebracorp"\nnew file mode 100644\n';
    assert.equal(scanDiff(quoted, patterns)[0].where, "path");
  });
});

describe("shownPath", () => {
  it("shows a clean path and hides one that holds a name", () => {
    assert.equal(shownPath("web/a.ts", patterns), "web/a.ts");
    assert.equal(shownPath("web/zebracorp.ts", patterns), "(hidden path)");
  });
});

describe("describeFinding", () => {
  it("says the place, the list and the line of the entry, never the text", () => {
    const [inFile] = scanDiff(diffOf("docs/a.md", 41, "+by zebracorp"), patterns);
    assert.equal(describeFinding(inFile), "docs/a.md:41 matches the tracked list, line 6");

    const [inBody] = scanText("fine\nfor zebracorp", patterns, { where: "PR body" });
    assert.equal(describeFinding(inBody), "PR body, line 2 matches the tracked list, line 6");

    const [inPath] = scanDiff(diffOf("a/zebracorp.md", 1, "+fine"), patterns);
    assert.equal(describeFinding(inPath), "a file path matches the tracked list, line 6");

    const [shown] = scanDiff(diffOf("private/a.md", 1, "+fine"), patterns);
    assert.equal(describeFinding(shown), "the path private/a.md matches the tracked list, line 9");

    const sourced = describeFinding({ ...inFile, source: "abc123def" });
    assert.equal(sourced, "abc123def: docs/a.md:41 matches the tracked list, line 6");
  });
});
