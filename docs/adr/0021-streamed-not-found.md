# 21. A streamed not-found answers 200 with noindex

## Status

Accepted.

## Context

The console (`web/`) is a Next.js 16 App Router app with Cache Components on. A page streams: Next
sends the prerendered shell first, and that first byte sets the status to 200. A `notFound()`,
`forbidden()` or `redirect()` that runs at request time comes after the shell, so it can no longer
change the status. Next then streams the not-found (or forbidden) UI with a
`<meta name="robots" content="noindex">` tag, and a redirect becomes a redirect in the browser.
Next's own docs describe this behaviour: `03-file-conventions/loading.md`, "Status codes", and
`03-file-conventions/not-found.md` (in `web/node_modules/next/dist/docs/01-app/03-api-reference/`).

There are ways to get a real 404 or 307 status: read the check above every streamed byte (a
blocking segment), split a page out of the layout that streams the shell, or answer in a proxy
before the render. Each one costs the console something. To keep a 404 for a flag that is off,
Evals, Sandboxes and Repositories were split out of `(console)` into route groups of their own.
Each group rendered its own copy of the console shell. So each navigation in or out of one of
these groups remounted the shell: the shell skeleton showed and the sidebar lost its scroll
position (RTL-2072).

## Decision

**A page that is not found, gated off or not allowed answers 200.** It shows the not-found (or
forbidden) UI, and Next writes its `noindex` tag. A redirect at request time, as from `/` for a
signed-in reader, may be a redirect in the browser. `web/src/app/streamed-status.test.ts` checks
the tags Next writes.

**No structure only for a status.** Do not restructure route groups, render a second console
shell, make a segment blocking or add a proxy only to get a real 404, 403 or 307. A gated area is
a nested route group under `app/(console)` whose layout calls `notFound()` when its flag is off,
for example `(evals-gate)`. `web/src/lib/console/wiring.test.ts` fails when a layout other than
`app/(console)/layout.tsx` renders `ConsoleLayout` or `ConsoleFrame`.

**A real status needs a stated need and Marcello's approval.** Compliance, an API or machine client,
or analytics that counts statuses can need one. It then comes from `web/src/proxy.ts`, before
streaming starts.

**Route handlers keep real statuses.** This record is about pages. A `route.ts`, the REST and MCP
APIs among them, answers with the status it means (404, 403, 307 and the others).

## Consequences

- The console renders one shell. A navigation anywhere in it keeps the sidebar mounted, with its
  scroll position.
- Some crawlers and monitoring tools report these pages as soft 404s. The `noindex` tag keeps them
  out of search results. A check that needs a real status must use an API route, not a page.
- A test of a gated page checks the not-found UI under the shell and the `;404` digest of
  `notFound()`, not the HTTP status (for example `web/src/lib/views/evals/tests/page-status.test.ts`).
