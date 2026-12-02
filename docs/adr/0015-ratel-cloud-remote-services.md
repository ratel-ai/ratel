# 15. A self-hosted install can use Ratel Cloud as a remote service

## Status

Accepted

## Context

A self-hosted install needs VMs for its sandboxes. Today it needs its own Boat account
(`BOAT_API_KEY`) or a local Docker host. The simulated sandbox builder and the tool simulator
are Cloud-only: their instructions, their prompt and their model key live in the private
checkout ([ADR-0003](0003-two-editions-one-application.md)).
[ADR-0014](0014-editions-ports-and-client-versions.md) states how the two editions depend on each
other through ports, and how the server records the client version.

## Decision

**Ratel Cloud serves its VM runtime, its builder and its simulator to a self-hosted install, over
HTTP, with a Ratel Cloud API key.** A self-hoster sets `RATEL_CLOUD_API_KEY` and needs no Boat
account. The VMs run in Cloud, under the quotas and the metering of the key's organization.

**Three adapters behind the existing ports.** The open-source core gets one adapter per port, and
no new port:

| Port | Adapter | Endpoints |
|---|---|---|
| `SandboxProvider` (`views/sandboxes/ports`) | `ratel` provider | `/vms`, `/snapshots` |
| `SandboxBuilderPort` (`contracts/sandbox-builder.ts`) | remote builder | `/builds` |
| `SimulatorModelPort` (`contracts/simulator-model.ts`) | remote simulator | `/simulate` |

`GET /account` gives the organization, the services that are on and the quotas, so the console
shows the state of the connection. The Cloud composition refuses the `ratel` provider: Cloud never
calls itself.

**The wire contract lives in the core**, in `web/src/lib/contracts/cloud-remote/`: a zod schema and
a type for each message, the endpoint table (`CLOUD_REMOTE_ENDPOINTS`: method, path, scope,
idempotency, size limits), and valid and invalid vectors. The client and the Cloud routes run the
same vectors. The rules:

- All paths are under `/api/cloud/v1`, with `Authorization: Bearer <key>`. The VM endpoints need the
  scope `cloud:vms`.
- An error is `{ "error": { "code", "message" } }`. The codes are a closed list: `unauthorized`,
  `forbidden_scope`, `not_found`, `quota_exceeded`, `budget_exceeded`, `service_off`, `too_large`,
  `invalid`. A 5xx or a network failure has no code: the client tries again or fails.
- Each id is opaque and Cloud mints it. No field carries the name or an id of the service that runs
  the VMs.
- Each POST needs an `Idempotency-Key` header: it creates something or it spends. Cloud keeps a key
  for 24 hours, for each organization. The same key with the same body gives the first answer
  again; Cloud keeps only a 2xx answer. The same key with another body, or while the first request
  still runs, gets `invalid`. The client sends a call again with the same key after a lost
  connection, a deadline or a 5xx. When such a repeat gets `invalid`, the first try may still run:
  the client fails the call and does not start a second run.
- `listVms` and `listSnapshots` give at most 500 items (`listItems`). The quotas of an organization
  keep one deployment below that, so v1 has no pages. A cursor would be a new optional field.
- Each endpoint names its size limits (`CLOUD_REMOTE_LIMITS`). A large file goes through an upload
  target: an HTTPS URL that gets no Ratel key. Only a loopback host may be `http:`, for a Cloud in
  development, and the client accepts it only when `RATEL_CLOUD_URL` is on a loopback host too.
- The console sends `User-Agent: ratel-console/<version> (oss)`, and Cloud records it.

**No callback for builds.** Cloud never calls a self-hosted install, which is often not reachable.
The console uploads the repository and the cases, starts the build, polls it, downloads the bundle
and pushes the version to itself. The remote builder says that it uses no VM and no push key of the
core (`SandboxBuilderPort.uses`, an additive field), and it pushes through the push pipeline of the
core in process (`tools.pushVersion`).

**Each project turns it on.** The builder and the simulator serve a project only when the key is
set, `GET /account` says that the service is on, and the project turned on `Use Ratel Cloud for
simulated sandboxes` (off by default; the console records who turned it on and when). Until then
the console sends no request for the project.

**What leaves a self-hosted install, and only when the operator sets the key:**

- Runtime: the image bundles, the files and the commands that it sends to its VMs, the VM labels and
  its `deploymentId`. Secret values reach a VM as files; Cloud never logs file contents.
- Builder: the repository at one commit, up to 20 redacted trace cases with their tool calls, and
  the facts of the agent (prompts, tool definitions). No file that the secret rules of the agent
  detection match goes. A repository larger than the upload limit goes as the folder of the agent,
  its entry point and the manifests at the root, and the build log says so.
- Simulator: the tool definition, the redacted arguments of one call and up to 8 redacted examples.

Nothing else leaves: no traces, no other projects, no user data. With no key, the console sends no
request to Cloud.

**What stays in Cloud:** the builder instructions, the simulator prompt, the model keys, and the
service that runs the VMs. One exception is accepted, see the accepted risk below.

**Accepted risk: a hostile repository can read the builder instructions.** The builder agent runs
in the build VM of the organization. It reads its instructions there, and it runs the code of the
repository to build and check the sandbox. Thus code in the repository can read the instructions
in that VM and send them out. We accept this risk: the instructions are not a key, and they give
no access to Cloud or to other organizations. To isolate the instructions from the code of the
repository, the agent must run that code in a second sandbox, and that stops `ratel run --local`
in the build VM.

**The version rule.** Inside `v1` a change is additive: a new optional field, a new endpoint. Both
sides ignore a field that they do not know. A breaking change (a removed or renamed field, a new
required field, a new value of a response enum, a new error code) is `v2`. Cloud serves `v1` for
at least 6 months after `v2` ships, and the `User-Agent` tells it which consoles still call `v1`.

## Consequences

- A self-hoster runs sandboxes and the simulated builder with one key, and no Boat account.
- Cloud carries the cost and the abuse risk of foreign workloads. Quotas, scopes, metering and the
  egress rules of the organization guard them, behind the flag `cloud-remote-services`.
- The builder instructions are confidential, not secret: a hostile repository can read them in its
  own build VM (the accepted risk above).
- A change of the contract starts in `contracts/cloud-remote/` with its vectors, and both sides
  follow. A new provider of `SandboxProvider` still needs no change of the contract.
