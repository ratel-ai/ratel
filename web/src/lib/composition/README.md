# `lib/composition` (L0)

The composition root. `RATEL_COMPOSITION` (`oss`, the default, or `cloud`) selects which set of
port implementations is mounted; a missing port stops the process at startup
(`instrumentation-node.ts`), never on the first request.

- `index.ts` — `createComposition` and the `composition` singleton the core reads.
- `OSS_EDITION` — the open-source edition's name, as `composition.edition` gives it. Compare
  against it, never the string.
- `ui`, optional on a composition: what an edition adds to the root layout and the account menu, and
  the pages it puts in place of the open-source defaults (the rail switcher, `/organizations`,
  `/org/<slug>/team`, `/org/<slug>/billing`, the organization's General and Danger zone settings, `/` itself), the project pages at `/project/<id>/models/<key>` (`ProjectPages`, a 404 for a key it lacks), the bar above the console and
  the boundary around each page, and the access gate around the console and `/onboarding`, which
  decides before the shell resolves its data, and the Agent health importer (`HealthImports`) and public share link (`HealthShare`). A loader, so the boot path never imports it. Absent
  in the open-source edition.
- `connect`, optional on a composition: `instrumentation-node.ts` calls it at startup with the
  core services (`CoreServices`: `toolCorpus`, `importedRuns`, `onboarding`), so the edition reads
  core data, stores imported runs and creates a project from its own page without importing a core
  module.
  Absent in the open-source edition.
- `organizationNav`: the organization pages an edition adds to the rail (Cloud: Members, Billing). The edition's optional `hiddenOrganizationNav(slug)` names paths to hide for one organization; the shell filters with it, and nothing is hidden without it. An item of any of the three nav slots may carry `keywords` (other words ⌘K finds it by); an organization or project item may carry a `shortcut` (the key after `g`).
- `projectNav`: named groups of edition project pages, a labelled section between the core pages and Catalog; a group with `row: { in: "setup" }` is instead one collapsible row between Catalog and Settings, its items the sub-pages (Cloud: the APIs row, with Embeddings and Tool Picker). Empty in the open-source edition, whose rail is unchanged.
- `ee-absent.ts` — what the `#ee-composition` alias resolves to in the open-source build: `null`.

## The edition folder

An edition is a folder of modules that the build reads
([ADR-0022](../../../../docs/adr/0022-edition-folder.md)). `RATEL_EDITION_DIR` names it at build
time: an absolute path, or a path relative to `web/`. Unset, the build is the open-source edition
(or, during the move, the legacy checkout at `ee/src` when it is there). A value that is not a
folder stops the build. Only the folder is required; each path below is optional.

| Path in the folder | Use |
|---|---|
| `src/composition.ts` | Exports `eeComposition: CompositionPorts`. The `#ee-composition` alias resolves to it when `RATEL_COMPOSITION=cloud` (`next.config.ts`). |
| `src/routes/` | An `app/` tree of route stubs. `scripts/link-ee.mjs` copies it to `src/app/(ee)/`. A stub re-exports a module of the edition. |
| `src/proxy.ts` | The Next.js proxy. Copied to `src/proxy.ts`. |
| `src/public/` | Static files. Copied into `public/` and listed in `.ee-public.json`. A file that the app ships is kept. |
| `src/` | Scanned by Tailwind for the console's CSS: `postcss-console-sources.cjs` names it as a source. No file is generated. With the legacy checkout, the whole checkout folder is scanned. |
| `tsconfig.json` | The TypeScript project of the build, read through `typescript.tsconfigPath`. See below. |
| `scripts/install-hooks.sh` | Run by `link-ee.mjs --auto` from the repository root. A failure only warns. |

Rules for an edition:

- **Its TypeScript project extends `web/tsconfig.json`.** `paths` and `include` of an extending
  file replace those of the base. So the edition's file gives `@/*` (to `web/src/*`) again, adds
  its own alias, and lists the app's `include` entries beside its own files. It can point
  `#ee-composition` at its own composition for the types. Without a `tsconfig.json` in the folder,
  the build uses `web/tsconfig.json`.
- **It imports the core only through `@/lib/contracts/*`**, and the core never imports it: the
  alias and the copied stubs are the only way in (`pnpm check:boundary`).
- **It resolves its own packages.** A module of the edition imports a package from where the
  module is, so the folder sits in a workspace that installs them.
- **The build root holds both.** The Turbopack root and the output-tracing root are the deepest
  folder that holds this repository and the edition folder. In the standalone output, `server.js`
  is at the path of `web/` from that root.

With ADR-0004 the root splits in two: `ports.ts` (the ports; imports no module) and
`registry.ts` (collects every module's `register.ts`; the one file allowed to import any layer).
