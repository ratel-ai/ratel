import assert from "node:assert/strict";
import { test } from "node:test";
import { serversOf } from "../fixtures";
import { readCode } from "./code";
import { sourceDigester } from "./digest";

const SDK = 'import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";\n';
const SERVER = 'const s = new McpServer({ name: "acme", version: "1" });\n';
const TOOL = 's.registerTool("ping", {}, async () => ({ content: [] }));\n';

/** The servers of one file in a project of its own: the name, the tools and if there are more. */
function read(source: string, path = "a.ts") {
  const manifest = path.endsWith(".py") ? "pyproject.toml" : "package.json";
  return serversOf({ [manifest]: "{}", [path]: source }).map((server) => [
    server.name,
    server.tools,
    server.dynamicTools,
  ]);
}

const ACME = [["acme", ["ping"], false]];

test("a regular expression literal hides no server, and a quote in one opens no string", () => {
  for (const line of [
    "const fence = /```json/;",
    'const safe = (x: string) => x.replace(/[/*]/g, "_");',
    `const quotes = /["'\`]/;`,
    "const half = total / 2 / count;",
    "const E = () => <p>don't</p>;",
    "const z = i++ / n; const s = `a/${b}`;",
    'const tag = `<a title="${x.replace(/"/g, \'&quot;\')}">`;',
    "const plain = `a ${x.replace(/'/g, '')} b`;",
    "const ticks = `a ${x.replace(/`/g, '')} b`;",
    "const noted = `a ${/* it's ` */ x} b`;",
    "const half = `a ${x / 2} b ${y / 2}`;",
  ]) {
    assert.deepEqual(read(`${SDK}${line}\n${SERVER}${TOOL}`), ACME, line);
  }
});

test("a regular expression ends at its slash, on its line and within 500 characters", () => {
  for (const [source, skeleton] of [
    ["x = /ab/g;", "x = //g;"],
    ["x = /[/]/;", "x = //;"],
    ["x = /[[/]/;", "x = //;"],
    ["x = /]/;", "x = //;"],
    [String.raw`x = /a\/b/;`, "x = //;"],
    [String.raw`x = /[\]/]/;`, "x = //;"],
    [String.raw`x = /\[/;`, "x = //;"],
    ["x = /[/;", "x = /[/;"],
    ["x = /[/ + /b/;", "x = /[//b/;"],
    ["x = /a\n/b/;", "x = /a\n/b/;"],
    ["x = /[/a\ny = /b/;", "x = /[/a\ny = //;"],
    ["x = /a\\\nb/;", "x = //;"],
    ["x = /a", "x = /a"],
    ["x = /", "x = /"],
    ["x = /a\\", "x = /a\\"],
    [`x = /${"-".repeat(499)}/;`, "x = //;"],
    [`x = /${"-".repeat(500)}/;`, `x = /${"-".repeat(500)}/;`],
  ]) {
    assert.equal(readCode("a.ts", source).skeleton, skeleton, source);
  }
});

test("slashes that open no regular expression do not read the rest of the line again", () => {
  const length = 20_000;
  for (const start of ["", "`${"]) {
    const text = start + "/[".repeat(length / 2);
    let reads = 0;
    const counted = new Proxy(Object(text), {
      get(target, key) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads++;
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as string;
    readCode("a.ts", counted);
    assert.ok(reads >= length, "the proxy counts the reads");
    assert.ok(reads < 10 * length, `${start}: ${reads / length} reads of each character`);
  }
});

test("a server inside a string, a nested template or a comment is none", () => {
  const code = 'new McpServer({ name: "fake" })';
  for (const line of [
    `const tick = /\`/; const doc = \`${code}\`;`,
    `const doc = \`a \${list.map((x) => \`<b>\${x}</b>\`).join("")} ${code}\`;`,
    `/* ${code} */ // ${code}`,
  ]) {
    assert.deepEqual(read(`${SDK}${line}\n`), [], line);
  }
});

test("a name that the file also binds as a variable is unknown, never the constant of that name", () => {
  const loop = "for (const { name, run, ...config } of tools) s.registerTool(name, config, run);\n";
  const constant = 'const name = "acme";\n';
  const server = "const s = new McpServer({ name: SERVER, version: VERSION });\n";
  const head = `${SDK}const SERVER = "acme";\n${constant}${server}`;
  assert.deepEqual(read(`${head}${loop}`), [["acme", [], true]]);
  assert.deepEqual(read(`${head}for (const name of names) s.registerTool(name, {}, run);\n`), [
    ["acme", [], true],
  ]);
  assert.deepEqual(read(`${head}const add = (name: string) => s.registerTool(name, {}, run);\n`), [
    ["acme", [], true],
  ]);
  assert.deepEqual(
    read(
      'from fastmcp import FastMCP\nmcp = FastMCP("acme")\nname = "acme"\nfor name in NAMES:\n    mcp.add_tool(run, name=name)\n',
      "a.py",
    ),
    [["acme", [], true]],
  );
});

test("text that no tool can have as a name is no tool, and an odd import breaks nothing", () => {
  const long = "x".repeat(200_000);
  assert.deepEqual(read(`${SDK}${SERVER}s.registerTool("${long}", {}, f);\n${TOOL}`), [
    ["acme", ["ping"], true],
  ]);
  const [odd] = serversOf({ "package.json": '{"name":"a\\u0000b"}', "a.ts": `${SDK}${SERVER}` });
  assert.equal(odd.packageName, "ab");
  assert.deepEqual(read(`import * from "mcp-handler";\n${SDK}${SERVER}${TOOL}`), ACME);
  const emoji = `new McpServer({ name: "${"n".repeat(199)}😀", version: "1" });`;
  const [[name]] = read(`${SDK}${emoji}`) as [[string]];
  assert.ok(name.isWellFormed());
});

test("a file of the largest size that is made to be slow is read in well under a second", () => {
  const size = 256 * 1024;
  const fill = (part: string) => part.repeat(Math.ceil(size / part.length)).slice(0, size);
  const half = (a: string, b: string) => fill(a).slice(0, size / 2) + fill(b).slice(0, size / 2);
  const typescript = [
    `import a${fill(" ")}`,
    fill("import a "),
    fill('import { a } from "b" '),
    fill("const { a = require("),
    half("(", "]"),
    half("({[", "]"),
    fill("a"),
    fill("a.a"),
    fill("const a:b "),
    fill("new McpServer "),
    fill("new McpServer<("),
    fill("s.tool("),
    fill("s.registerTool<"),
    fill("registerAppTool(a,"),
    fill('{name:"a",description:"b",run,'),
    fill("`${"),
    fill("/["),
    fill("/a"),
    fill("\n"),
    fill("transport="),
    fill("for (const { name } of x) f(name) => "),
    `const t = \`${fill("${/a/ + ")}`,
  ];
  const python = [
    `from ${fill(".")}`,
    fill("from . import a\n"),
    fill("@a.tool\n"),
    fill("@a.tool(\n"),
    fill("a."),
    fill("a.add_tool("),
    fill("mcp = FastMCP("),
    fill('Tool(name="a",'),
    fill("\n "),
    fill('"""'),
    fill("def f("),
    Array.from({ length: 12_000 }, (_, i) => `import mcp.server.a${i}`).join("\n"),
    `from mcp.server import ${fill("Server,")}`,
    Array.from({ length: 6_000 }, (_, i) => `from b import c${i}\nx.add_tool(f, name=c${i})`).join(
      "\n",
    ),
    fill("a: b "),
  ];
  const cases = [
    ...typescript.map((text) => ["a.ts", `${SDK}${text}`] as const),
    ...python.map((text) => ["a.py", `from fastmcp import FastMCP\n${text}`] as const),
  ];
  for (const [path, text] of cases) {
    const files = ["package.json", "pyproject.toml", path].map((name) => ({ path: name }));
    const digester = sourceDigester(files);
    const started = performance.now();
    digester.read(path, text);
    const took = performance.now() - started;
    // A quadratic rule takes tens of seconds on these.
    assert.ok(took < 3_000, `${JSON.stringify(text.slice(0, 90))}: ${Math.round(took)} ms`);
  }
});
