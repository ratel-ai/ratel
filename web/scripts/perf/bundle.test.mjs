import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeTable, firstLoad, kb, moduleKey, parseJsonLines } from "./bundle.mjs";

const C = "[client-fs]/_next/static/chunks";
const part = (filename, source_path, size, compressed_size) => ({
  type: "part",
  route: "/r",
  filename,
  source_path,
  size,
  compressed_size,
});

const records = [
  { type: "group", kind: "bootstrap", outputs: [`${C}/boot.js`] },
  { type: "group", kind: "render_dependent", outputs: [`${C}/page.js`, `${C}/page.css`] },
  // A page chunk listed by two groups counts once.
  { type: "group", kind: "render_dependent", outputs: [`${C}/page.js`] },
  { type: "group", kind: "async", outputs: [`${C}/codemirror.js`] },
  // Server chunks are never first-load JS.
  {
    type: "group",
    kind: "render_dependent",
    outputs: ["[output]/web/.next/server/chunks/ssr/a.js"],
  },
  part(
    `${C}/boot.js`,
    "[project]/node_modules/.pnpm/next@16/node_modules/next/dist/client/app.js",
    1000,
    400,
  ),
  part(
    `${C}/page.js`,
    "[project]/web/src/components/console/Page.tsx [app-client] (ecmascript)",
    300,
    100,
  ),
  part(
    `${C}/page.js`,
    "[project]/node_modules/.pnpm/@base-ui+react@1/node_modules/@base-ui/react/x.js",
    200,
    80,
  ),
  part(`${C}/page.css`, "[project]/web/src/app/globals.css", 500, 50),
  part(`${C}/codemirror.js`, "[project]/node_modules/@codemirror/view/dist/index.js", 9000, 3000),
  part("[output]/web/.next/server/chunks/ssr/a.js", "[project]/web/src/lib/x.ts", 7000, 2000),
];

test("first-load JS counts the non-async client chunks once, and leaves async and server chunks out", () => {
  const result = firstLoad(records);
  assert.deepEqual(result.js, { files: 2, size: 1500, gzip: 580 });
  assert.deepEqual(result.css, { files: 1, size: 500, gzip: 50 });
  assert.deepEqual(
    result.heaviest.map(({ module, gzip }) => [module, gzip]),
    [
      ["next", 400],
      ["web/src/components/console/Page.tsx", 100],
      ["@base-ui/react", 80],
    ],
  );
  assert.equal(firstLoad(records, { top: 1 }).heaviest.length, 1);
});

test("a module is its npm package, or its file in the app", () => {
  assert.equal(
    moduleKey("[project]/node_modules/.pnpm/d3-zoom@3/node_modules/d3-zoom/dist/d3-zoom.mjs"),
    "d3-zoom",
  );
  assert.equal(
    moduleKey("[project]/node_modules/@codemirror/view/dist/index.js"),
    "@codemirror/view",
  );
  assert.equal(
    moduleKey(
      "[project]/web/src/components/console/dashboards/RqlEditor.tsx [app-client] (ecmascript)",
    ),
    "web/src/components/console/dashboards/RqlEditor.tsx",
  );
});

test("the table has one row per route, in kB", () => {
  const table = analyzeTable({
    routes: [
      {
        name: "overview",
        route: "/project/[projectId]",
        js: { files: 2, size: 1500, gzip: 580 },
        css: { files: 1, size: 500, gzip: 50 },
      },
    ],
  });
  assert.match(table, /^\| Page \| Route \| First-load JS \(gzip\)/);
  assert.match(
    table,
    /\| overview \| `\/project\/\[projectId\]` \| 0\.6 kB \| 1\.5 kB \| 2 \| 0\.1 kB \|/,
  );
  assert.equal(kb(677293), "677.3 kB");
  assert.deepEqual(parseJsonLines('{"a":1}\n\n{"b":2}\n'), [{ a: 1 }, { b: 2 }]);
});
