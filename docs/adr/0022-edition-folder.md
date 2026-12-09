# 22. An edition is a folder that `RATEL_EDITION_DIR` names

## Status

Accepted. Supersedes [ADR 0003](0003-two-editions-one-application.md) for where an edition
lives and how the build reaches it. The ports, the composition root and the two image targets
of 0003 stay. During the move, a build with the variable unset still reads the folder that
0003 names, when it is there.

## Context

ADR 0003 put the edition's modules in a checkout inside this repository, and this repository
named that layout in its build: the composition alias, the link step, the TypeScript project,
the Tailwind sources and a public manifest for the edition's packages. So this repository knew
the edition. A new dependency of the edition changed the lockfile here, and a change of the
edition's layout needed a pull request here.

This repository must build, test and release alone. An edition must own its manifest, its
lockfile, its image and its release rhythm, and it must choose the commit of this repository
that it builds on.

## Decision

**One extension point: the environment variable `RATEL_EDITION_DIR`.** It names the edition
folder, as an absolute path or as a path relative to `web/`. It is read at build time only,
by `scripts/link-ee.mjs`, `web/next.config.ts` and `web/postcss-console-sources.cjs`. Unset, the build is the open-source edition.
A value that is not a folder stops the build.

**The edition folder has a fixed shape**, written in full in
[`web/src/lib/composition/README.md`](../../web/src/lib/composition/README.md):

| Path in the folder | What the build does with it |
|---|---|
| `src/composition.ts` | The target of the `#ee-composition` alias when `RATEL_COMPOSITION=cloud`. |
| `src/routes/` | Copied to `web/src/app/(ee)/`. |
| `src/proxy.ts` | Copied to `web/src/proxy.ts`. |
| `src/public/` | Its files are copied into `web/public/`, never over a file of the app. |
| `src/` | Scanned for Tailwind classes by the console's build (`web/postcss-console-sources.cjs`). |
| `tsconfig.json` | The TypeScript project of the build (`typescript.tsconfigPath`). It extends `web/tsconfig.json` and adds the edition's files and aliases. |
| `scripts/install-hooks.sh` | Run by `link-ee.mjs --auto`, best effort. |

Only the folder itself is required. Each path is optional.

**The build root follows the folder.** The Turbopack root and the output-tracing root are the
deepest folder that holds this repository and the edition folder. With the variable unset they
are this repository, as before.

**The edition resolves its own packages.** Its modules import packages from where they are, so
the edition folder sits in a workspace that installs them. This repository does not list them.

**Copies stay copies.** Next.js reads routes, the proxy and static files only from the app's
tree, so the link step still copies them, and every copy is git-ignored.

**No tracked file reads a generated file.** `globals.css` compiles with no step before it: the
MCP Apps views and the tests compile it without the link step. So the console's PostCSS plugin
names the edition's `src/` as a Tailwind source from the environment, and nothing is written.

## Consequences

- An edition can live anywhere: beside this repository, or above it with this repository as a
  pinned checkout inside. A change of the edition needs no change here.
- The contract between this repository and an edition is the folder shape above, the
  `CompositionPorts` and the modules under `@/lib/contracts/`. A change to one of them is a
  change to a public interface.
- With an edition outside this repository the build root is higher. The standalone output then
  holds `server.js` at the path of `web/` from that root, and the edition's image must start it
  from there.
- The MCP Apps views do not scan the edition folder: only the console's build names it.
- A wrong `RATEL_EDITION_DIR` fails the link step, and so `dev`, `build` and `typecheck`. It does not build the open-source edition in
  silence.
- The fallback to the folder of 0003, the public manifest of the edition and the edition alias
  in `web/tsconfig.json` are removed when the edition has moved.
