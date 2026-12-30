# 14. Editions: Cloud-only capabilities behind ports, and client versions on API requests

## Status

Accepted. Builds on [0003](0003-two-editions-one-application.md) and
[0007](0007-sdk-wire-contracts.md).

## Context

Ratel is open core. One tree builds two editions (0003): without `ee/src` it is the open-source
edition, with it it is Ratel Cloud. Some capabilities are Cloud only: the eval judge of Cloud
(`EvalJudgePort`), the hosted APIs (`/v1/embeddings`, Tool Picker), and, with the GitHub connection
(ratel#559), the builder of simulated environments (`SandboxBuilderPort`) and the simulator model
(`SimulatorModelPort`).

If an open-source install called Ratel Cloud at run time, each Cloud change would have to be safe
for every self-hosted version in use, and nobody knows which versions those are. Two questions
follow: which way the editions may depend on each other, and how the server learns which client
versions call it.

## Decision

**1. A Cloud-only capability is an in-process adapter behind an optional port.** The adapter lives
in `ee/src` and plugs into an optional member of `CompositionPorts`
(`web/src/lib/contracts/composition.ts`). The open-source build has no adapter, and the console
shows the capability as absent. The open-source console makes no request to a Ratel Cloud API,
with one exception: when the operator sets `RATEL_CLOUD_API_KEY`, the install calls the Ratel
Cloud remote services of [ADR-0015](0015-ratel-cloud-remote-services.md) (VMs, builder,
simulator) under `/api/cloud/v1`. Without that key, it makes no such request. ADR-0015 is the
remote service that decision 4 below allows. Checked on `main` for this record:

- `web/src/lib/adapters/oss/`: no adapter makes an HTTP request, except the embedding provider,
  which calls the OpenAI-compatible URL that the operator configures (default
  `https://api.openai.com/v1`), not a Ratel host.
- A search of `web/src` outside `ee/` for `app.ratel.sh`, `cloud.ratel.sh` and `api.ratel.sh`
  finds nothing. The other `ratel.sh` URLs are documentation links (`docs.ratel.sh`, `ratel.sh`)
  that a person opens.
- Each `fetch(` of the console code calls a relative `/api/...` path of the same install.
- `pnpm check:boundary` (`scripts/check-ee-boundary.mjs`) fails CI when public code imports from
  `ee/`, so no Cloud adapter can enter the open-source build.

**2. The dependency goes one way.** Cloud depends on the core contracts (`@/lib/contracts/*`). The
core never depends on Cloud. A port contract changes only by addition: a new optional member, or
a new optional field. A removal or a change of meaning is a new member, and the old one stays until
the Cloud adapters stop using it. A change of a port comes with a contract test that each edition
runs.

**3. Each client of a Ratel-hosted API names itself and its version.** These clients are the CLI,
the TypeScript SDK, the Python SDK and a sandbox at run time. They can be older than the server.
Each request sends `User-Agent: ratel-<client>/<version>`, where `<client>` is `cli`, `sdk-ts`,
`sdk-python` or `console`, and `<version>` is the package version. The runtime can follow
(`ratel-sdk-ts/1.4.0 node/24`). The server (`web/src/lib/platform/client-version.ts`, called by
`withRequestLog`, which wraps each `/api/v1` route and the other API routes) tags the request span with `ratel.client.name` and
`ratel.client.version`, and adds `client_name` and `client_version` to the `api_request` log line.
It accepts only that pattern at the start of the header, with a version of at most 32 characters
and no line break. It never refuses a request on the header, and it stores nothing in a table. One
place changes what a request does: the CLI sends each default of `ratel.yaml` as a param of an eval run,
so the start of a run does not read a default of the CLI as a value that a person named
(`web/src/lib/views/evals/cli-defaults.ts`, which says when it goes). A request with no header, or the header of another tool, is accepted as before.

**4. A Cloud capability offered to self-hosted consoles is a versioned remote service.** The first
one is ADR-0015 (`RATEL_CLOUD_API_KEY`). For each one, the console becomes one more client of decision 3: it sends
`User-Agent: ratel-console/<version> (oss)`. The service is versioned (`/v1/...`) and keeps each
version alive for a period that we state when we publish it.

## Consequences

- Free to change: a Cloud adapter in `ee/src`. Only Cloud runs it, and Cloud deploys with the core.
- Needs care: a port contract (additions only, decision 2), and the wire contracts the SDKs and the
  CLI speak (owned by `ratel-ai/ratel-sdk`, 0007). A client in the field speaks an older version.
- To read the versions in use: group the `api_request` log lines, or the request spans, by
  `client_name` and `client_version` over a period. Before a change of a hosted API, check that no
  client version in use depends on what changes.
- Not solved: a client that sends no header, an older SDK or a stock OTel exporter. Its requests
  are counted as unknown. Ratel cannot tell its version.
