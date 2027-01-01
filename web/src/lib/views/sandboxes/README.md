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
| `boat` | `adapters/boat-provider.ts` | Your own account on the VM service. A VM that builds an image from its source (`buildsSource`) has the size `BOAT_BUILD_VM_TYPE` (unset: at least `default`, 4 vCPU and 8 GB), and each other VM has `BOAT_VM_TYPE`. The key needs the `evals` preset (`network.write` for the allow-list network of a smoke or run VM). A 403 of a scoped key (`api_key_action_forbidden`, `api_key_sandbox_forbidden`, `api_key_expired`) is an account refusal that names the code and what the key lacks |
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

## The place of a run on its VM

A VM takes `MAX_RUNS_PER_VM` (4) runs that work, and has at most `MAX_CONTAINERS_PER_VM` (8)
containers. An HTTP run gives its place back when its agent answered, not when its container
stopped: a container that ignores SIGTERM stops only after `STOP_GRACE_S`. The run stays `running`
until the container stopped, so its token still takes the last spans, and a run that ended has its
complete trace. The mark is `sandbox_runs.answered_at` (migration 0171).

- **Memory** (`domain/vm-memory.ts`): the run gives its place back only when 4 more containers fit
  in the free memory of the VM, each as large as the highest peak that the VM has seen, plus a
  reserve of 768 MB (the VM service keeps 512 MB of each VM for itself). The VM reports the figures
  with the logs of the run. With a figure missing (cgroup v1, a kernel before 5.19) the run holds
  its place until its container stopped.
- **The kernel order** (`oom_score_adj`): if the memory of the VM still ends, the kernel ends a
  container that answered before one that works. Only root can set it, so the command uses `sudo -n`
  where it does not run as root. When it is not set, the run holds its place.
- **Why a run held its place:** the log line `run holds its place`, with the `run_id` and the figures
  of the VM in `memory`. A `kill_first` that is not 1000 is the kernel order. A line that is missing
  or has no number is a figure that the VM does not have. With all figures there, the memory was too
  small. A run that gave its place back has `sandbox_runs.answered_at`.
- **Who counts such a run:** the claim of a VM (as one of the 8, not of the 4), the idle rule and the
  sweep. `sandbox_concurrent_instances` does not.
- **A container that does not stop:** the VM gets `draining`. It takes no new run, and goes when its
  last run ended (`retireVm`).
- A run in command mode, a run whose agent can still work (a timeout, a cut answer), the smoke check
  and the runs of an MCP server hold their place to the end.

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

## The origin of a version

A version keeps the branch and the pull request of its commit when its push or its build named them
(`domain/origin.ts`, columns `git_branch`, `git_pull_request` and `git_pull_request_title` of
`sandbox_versions`, migration 0155). Ratel never looks them up from the commit: one commit can be on
many branches and pull requests. The push body's `git` (protocol `sandbox/v1`, as `ratel push --ci`
sends it) may carry, next to `commit` and `dirty`:

| Field | Type | Kept |
|---|---|---|
| `branch` | string | Up to 255 characters, with no control character. `refs/heads/` is removed. `HEAD` (a detached HEAD) is no branch |
| `pullRequest` | integer | 1 to 2147483647 |
| `title` | string | Only with a valid `pullRequest`, as the pull request title: its first line, without control characters, cut to 200 characters. Without a pull request, `ratel push --ci` sends the commit subject here, and it is not kept |

A field of the wrong type or over its limit is dropped. It never refuses the push. An old client that
sends only `commit` and `dirty`, or no `git`, gets a version with no origin. A source build
(`repositories/source-build`) and a simulated build (`repositories/builder`) keep the branch and
the pull request of the event that started them on their `sandbox_builds` row. A version with no
origin of its own (one from before these columns, or one a simulated build pushed) reads the origin
of the build that made it: `sandbox_builds.sandbox_version_id`, in the same project
(`adapters/drizzle-version-store.ts`). Ratel does not read `repository_commits` for it (one row per
commit: its branch and title are the first ones seen, and a later pull request number can join a
commit message) nor `github_events` (a commit lookup). The wire view of the push API (`versionView`) does not change; the console
(`page-model`) and the MCP tools `sandbox_list` and `sandbox_get_version` show the origin, and
`version-label.ts` gives the one name of a version: the branch with the number of its pull request
(`fix/refunds (#123)`), else `#123` (a pull request with no known branch), then the short commit;
with no origin the short commit, else the version id. The console shows a GitHub icon before it
(branch, pull request, commit) and the commit small and faint. The pull request title stays in the
tooltip and the accessible name (`text`), which the MCP tools also read. The console names a branch
or pull request once, on its newest push (`olderOfOriginIds`): an older push of the same origin is
named by its commit, and its `text` and tooltip still name the origin. The MCP tools name the origin
of each version. A list shows the short
version id too, and a chip or a reply shows it when another version has the same name
(`repeatedVersionIds`): two pushes of one dirty HEAD, or two CI runs of one pull request.

**A run by name** (a sandbox and no version id) never takes code that is not merged (RTL-847). One
rule, `domain/by-name.ts` (`newestByName`), and `VersionStore.newestReady` choose the version for
each reader: the newest ready one that is not `onlyById`. The store sets `onlyById`
(`adapters/only-by-id.ts`) from the origin above: a pull request, or a branch that is not the default
branch of the linked repository that has the commit (`project_repositories`,
`repository_commits`; with no row of the commit, any linked repository of the project). A commit of
a repository that is not linked is excluded only as a pull request, and a version with no origin
runs by name. A build that did not end yet is found by its key (`build_key_id`). When only `onlyById` versions are ready, a run by name is refused with their ids
(`onlyByIdRefusal`). The snapshot sweep always keeps the version that a run by name takes. The
console marks an `onlyById` version (`OnlyByIdBadge`) and the MCP tools give the field.

