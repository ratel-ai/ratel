# `views/sandboxes`

Ratel sandboxes: the push API, the image build job, the runs and the sweeps on VMs of a provider.
`../README.md` lists the files. Other modules import `index.ts` only; it also gives the page
addresses (`sandboxesHref`, `sandboxHref`) for links to the console.

## Providers

A provider runs the VMs (`ports/sandbox-provider.ts`, `SandboxProvider`). `adapters/provider-from-env.ts`
picks one from the server settings. An explicit `SANDBOX_PROVIDER` wins. Unset, it is `boat` when
`BOAT_API_KEY` is set, else `ratel` when `RATEL_CLOUD_API_KEY` is set, else none.

| Name | Adapter | Notes |
|---|---|---|
| `ratel` | `adapters/ratel-provider.ts` | The VMs of Ratel Cloud (ADR-0015), through `lib/platform/ratel-cloud/client.ts`. Refused in the Cloud composition: Cloud never calls itself. A refused quota or a service that is off is an account refusal that names Ratel Cloud |
| `boat` | `adapters/boat-provider.ts` | Your own account on the VM service. The key needs the `evals` preset (`network.write` for the allow-list network of a smoke or run VM). A 403 of a scoped key (`api_key_action_forbidden`, `api_key_sandbox_forbidden`, `api_key_expired`) is an account refusal that names the code and what the key lacks |
| `local-docker` | `adapters/local-docker-provider.ts` | The local Docker daemon, for development only. Refused in production; Cloud accepts it only on `next dev` |

`provider-choices.ts` lists the three as equal choices for the notice "Sandboxes are not configured"
and for Organization settings > Ratel Cloud. `ratel-cloud-status.ts` is the read of that section
(`GET /account`) and of the MCP tool `get_ratel_cloud_status`. With no key it sends no request.
`push-api.ts` also has `pushVersionInProcess`: the same create, upload and finalize as the push
routes, with no key and no request, for a builder that runs in Ratel Cloud (`tools.pushVersion`).
`tests/fake-ratel-cloud-server.ts` answers the VMs, the builds, `simulate` and `account`.
In the Cloud composition both list no choice and name no provider: the members of a Cloud
organization do not run the server.

## Add a sandbox provider

1. Implement `SandboxProvider` in `adapters/<name>-provider.ts`. Map the errors of the service onto
   the errors of the port (`ProviderRateLimited`, `ProviderAtCapacity`, `ProviderUnavailable`,
   `ProviderRefused`). No message names the service. Keep the VMs and the snapshots of each
   deployment apart (`deploymentId`, `domain/snapshot-name.ts`).
2. Pass the contract test: add a `contract(...)` entry in `tests/provider-contract.test.ts` that runs
   the adapter against a fake of the service (see `tests/fake-boat-server.ts` and
   `tests/fake-ratel-cloud-server.ts`). `tests/provider-contract.ts` is the contract.
   `tests/provider-contract-docker.test.ts` runs it on real Docker VMs, in the nightly lane.
3. Register the name in `adapters/provider-from-env.ts` (`ProviderKind`, `sandboxProviderKind`,
   `createProvider`), add it to `SANDBOX_PROVIDER` in `web/src/config.ts` and `web/.env.example`,
   and add a test of the choice to `tests/provider-from-env.test.ts`.

## The agent config of a run

A run's token (`rtl_run_…`, the `RATEL_API_KEY` of its container) also reads
`GET /v1/agent-config` (#810), and only that route besides trace ingest (`run-config.ts`). It reads
the published prompts and models of the run's own project, read-only, while the run is queued or
running. A run started with `promptPins` (a prompt name → a `prompt_versions` id: a version or a
candidate) gets that version of the prompt instead of the live one; nobody else does. A pin that
does not resolve to a version of the project with that name is refused (409).

Each read is kept in `sandbox_run_config_reads`: the prompts it served with their versions, or why
it refused. `sandbox_get_run` returns them as `agentConfig`, with a warning when a pinned run did
not read its prompts (the agent used its code fallback) or a read was refused. A fix test
(`views/fix-tests`) reads them to verify which prompt version each run used.
