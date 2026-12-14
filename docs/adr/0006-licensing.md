# 6. Licensing: Apache-2.0 for all components, no copyleft

## Status

Accepted. Rewritten on 2026-12-14: all components moved from MIT to Apache-2.0.

## Context

This repository holds the self-hosted platform and its UI packages. People install and run
it; they do not embed it in their products. The value Ratel defends is the managed cloud's
intelligence and operations (the private Cloud edition, the hosted models and compute), not a
license barrier around open-source code.

Until 2026-12-14 this repository was MIT. Apache-2.0 gives the same freedom as MIT, and adds
an explicit patent grant from each contributor and a statement that the license grants no
trademark rights. The engine (`ratel-ai-core`) was already Apache-2.0 for its patent grant.

## Decision

| Component | License |
|---|---|
| `web` (`@ratel/platform`), the open-source server and its Docker image | Apache-2.0 |
| `mcp-apps`, `packages/brand`, `packages/design-system` | Apache-2.0 |
| `examples` | Apache-2.0 |
| `ee/package.json`, `ee/tsconfig.json` (manifests only, `"private": true`) | not distributed; no license field |
| `ee/src` (the Cloud edition modules) | proprietary, in the private `ratel-ai/ratel-platform` repository, never in this repository |

`LICENSE` at the root carries the Apache License 2.0. `NOTICE` carries the copyright and the
third-party attributions. The published images (`ratelai/ratel` and `ratelai/ratel-demo`) carry
both files at `/app` (`web/Dockerfile`). Each manifest that has a `license` field declares `Apache-2.0`.

**No AGPL, SSPL, BSL or other copyleft or source-available license in this repository.** A
restrictive license would slow the self-hosted adoption the open-source edition exists for.
Only a later ADR changes this.

Published versions keep the terms they shipped under: code released before 2026-12-14 stays
available under MIT for the copies people already have.

The SDKs, including the engine (`ratel-ai-core`), are MIT. That decision belongs to
[ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk).

## Consequences

- Self-hosters, contributors and forks get Apache-2.0 terms, with its patent grant. A
  contribution is licensed under Apache-2.0 (section 5 of the license).
- A redistributor keeps the `NOTICE` file and marks the files they change (section 4).
- The license grants no right to the Ratel name or marks (section 6).
- The platform depends on the SDK and the engine. Both are compatible with an Apache-2.0
  application, and nothing in the tree is more restrictive for a consumer.
- Anyone may host the open-source server. The Cloud edition's private modules are not part of
  it and stay proprietary.
