# Connect a GitHub repository (design note, RTL-408)

**Status:** built behind the flag, as a draft (RP-491 to RP-532). Nothing is merged or deployed. The design was agreed with Marcello on 2026-11-27 and changed to app-first on 2026-11-29. This note describes the code as it is. The module README, [`web/src/lib/views/repositories/README.md`](../web/src/lib/views/repositories/README.md), has the file-by-file detail.
**Flag:** `githubRepositories` (`FF_GITHUB_REPOSITORIES`). It is off by default and gates every surface below.
**Builds on:** the eval core (RP-308: sandboxes, `ratel push`, datasets, evals, runs, baseline).

## Goal

A project links its GitHub repositories. Ratel finds the agents in the code, links them to the agents that send traces, and gives each pull request a before/after of the evals that the change touches. Each commit can become a version, with no `ratel push` by hand. Ratel works out what changed and runs only the evals that test that change.

## The flow

```
GitHub App install ──setup URL + OAuth code──▶ GET /api/github/setup ──▶ project_github_installations
Settings > Repositories or MCP repository_link ──▶ project_repositories ──▶ repository_detect ──▶ code_agents
                                                                                                    │
                                     code_agent_links (agent key by name, tools, model, prompt) ◀───┘

GitHub ──webhook──▶ POST /api/v1/github/webhook (signature, dedupe by delivery id, flag per project)
   │  push, pull_request ─────────▶ repository_commits (queued)
   │  push to default branch ─────▶ repository_detect (again)
   │  push, pull_request ─────────▶ rebuild of `simulated` code agents ──▶ sandbox_builds
   │  pull_request (same repo) ───▶ repository_before_after ──▶ pull_request_checks
   │  installation(_repositories) ▶ unlink, revoke the CI key
   └─ 8 kept event types ─────────▶ github_events (90 days) ──▶ trace commit inference, alerts, MCP

Two paths to a version of a commit:
  image:     customer CI ──ratel push --ci (diff, PR, base)──▶ sandbox_versions + repository_commits (push)
  simulated: sandbox_builds ──SandboxBuilderPort (Ratel Cloud)──▶ ratel push ──▶ replay of 20 traces ──▶ ready

repository_before_after: the change (pushed diff, else GitHub's comparison) → selectEvals()
   → after version (the head commit's) + before version (the base commit's, else the default branch's)
   → one eval run per selected eval on each → one PR comment, updated in place
```

## 1. How Ratel reaches the repository

| Option | For | Against |
|---|---|---|
| **GitHub App** (chosen) | Installed per repository, with narrow permissions. Its installation tokens last one hour and are minted when needed. Webhooks come with it. It acts as a bot, not as a person, so it keeps working when someone leaves. PR comments come with the same install. | A self-hosted deployment has to create its own App. One-time setup. |
| OAuth App | Simple sign-in. | A person's token with the broad `repo` scope. It stops working when that person leaves. Webhooks are separate. |
| Fine-grained token | Nothing to install. | A long-lived secret for each project, which expires and is renewed by hand. No webhooks. |

**Chosen:** a GitHub App. Each deployment reads its App from config, Cloud and self-hosted alike. There is no edition port.

**Config** (`web/src/config.ts`, `web/.env.example`):

| Variable | Use |
|---|---|
| `FF_GITHUB_REPOSITORIES` | The flag. |
| `GITHUB_WEBHOOK_SECRET` | Checks each delivery. Unset, the webhook route answers 404. |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` | Mint installation tokens. Unset, nothing calls GitHub. |
| `GITHUB_APP_SLUG` | The install link, `https://github.com/apps/<slug>/installations/new`. |
| `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | The App's OAuth client: the setup trades the install's code for the person's installations. The secret also signs the install link's `state`. Unset, the setup refuses every installation. |

The install link exists only when the App id, the private key, the slug and the OAuth client are all set.

**Local development without an App:** `GITHUB_APP_FAKE=1` (with `FF_GITHUB_REPOSITORIES`, never in production) puts an in-memory GitHub behind the console. `Connect GitHub` installs it at once, and it holds one repository, `ratel-demo/support-agents`, the demo repository of `web/scripts/demo-github-flow.mts`. What it is given (pull requests, secrets) lives in the server's memory until a restart.

**App settings:**

- Webhook URL: `<base>/api/v1/github/webhook`, with the webhook secret.
- Setup URL: `<base>/api/github/setup`, with "Request user authorization (OAuth) during installation" on.
- Subscribed events: every event of the table below, Repository included (it keeps the stored default branch current).

**Permissions** (repository):

| Permission | Why |
|---|---|
| Metadata: read | Always. |
| Contents: write | Read the tree, the files, the tarball and the comparison at a commit. Write the branch `ratel/setup`. |
| Pull requests: write | Open the setup pull request. Write the before/after comment (issue comments API). |
| Workflows: write | GitHub refuses a commit that touches `.github/workflows/` without it. |
| Secrets: write | Set the Actions secret `RATEL_API_KEY`. |
| Deployments: read | The `deployment` and `deployment_status` events. |
| Actions: read | The `workflow_run` event. |
| Checks: read | The `check_suite` event. |

Without a write permission, each setup write answers "GitHub refused the change".

**Webhook events:**

| Event | What Ratel does |
|---|---|
| `push` | Records the commit when the branch makes versions. A push to the default branch queues the detection again. Starts the rebuild of `simulated` code agents. Stored in `github_events`. |
| `pull_request` (`opened`, `synchronize`, `reopened`, `ready_for_review`) | Records the head commit. Queues the before/after. Starts a rebuild when the rule asks for it. Stored in `github_events`, with every action. |
| `pull_request_review`, `release`, `deployment`, `deployment_status` | Stored in `github_events`. |
| `workflow_run`, `check_suite` | Stored in `github_events`, only when `completed`. |
| `installation` (`deleted`, `suspend`) | Removes the installation's grants and links in every project, and revokes their CI keys. Runs whatever the flag. |
| `installation_repositories` (`removed`) | Removes the links to the removed repositories and revokes their CI keys. Runs whatever the flag. |
| `repository` (`edited`, with `changes.default_branch`) | Moves every link of the repository to its new default branch: builds, push triggers and detection follow it. Runs whatever the flag. The App must subscribe to the Repository event. |
| `ping` and every other event | Ignored (202). |

**Which commits make versions:**

- The head commit of a push to the default branch, plus the branch patterns the link lists (`version_branches`, for example `release/*`).
- The head commit of a pull request from the same repository, compared with its base, when the link takes pull requests (`pull_requests`, on by default).
- A pull request from a fork is ignored: not recorded, not built, not run (decided 2026-11-27).
- Tags, deleted branches and every other event make no version.
- One commit is one row per project, whether a push or a pull request named it.

**Repositories per project:** several (decided 2026-11-27). Each link has its own `config_path` (default `ratel.yaml`), and a monorepo can link the same repository from several projects. The CI setup (the secret `RATEL_API_KEY` and the setup pull request) belongs to one project only: while another project's link holds it, the key setup and the setup pull request are refused with `repository_taken`. A push from CI (`ratel push --ci`) records its commit inside the key's project only: the repository id it sends is a claim, and a push never makes or confirms a link. Only the App's installation check links a repository (see Security).

## 2. How the agent becomes a version

| Option | For | Against |
|---|---|---|
| A. Our builder on the sandbox VMs | Nothing to set up in the customer's repository. It reuses the VM provider and the push path. | A build costs VM time and model spend. A build that needs private registries or secrets needs more work. |
| B. GitHub Actions runs `ratel push --ci` | It works with no new infrastructure. Build secrets stay in the customer's CI. GitHub keeps secrets from fork PRs. | It needs a workflow file and a Ratel key in the repository secrets. |
| C. Pull from a registry (GHCR, ECR) | No build at all. | Registry credentials for each project, and the customer must already publish images. |

**Decided (2026-11-29, app-first):** the customer installs Ratel's App. Each code agent then takes one of two sandbox paths (`code_agents.sandbox_path`). The setup proposes `image` when the agent has a Dockerfile, else `simulated`. C is not built.

### The `image` path (B)

The customer's CI runs `ratel push --ci` on each commit. The setup writes the workflow and the key for the customer:

1. **The CI key** (`repository_provision_ci_key`): a project API key with the scopes `sandboxes:read`, `sandboxes:write`, `evals:read` and `evals:write`. Ratel seals it with the repository's public key and sets it as the Actions secret `RATEL_API_KEY`.
2. **The setup pull request** (`repository_open_setup_pr`): from the branch `ratel/setup` into the default branch. It adds the workflow of `ratel init --ci` (`setup/templates.ts`, a copy of the ratel-sdk template). One image agent gets `.github/workflows/ratel.yml`. Several get `ratel-<folder>.yml` each. The workflow pushes on each same-repository pull request and on the default branch. On the default branch it also runs the evals against their baselines.
3. **The setup prompt:** for each image agent, a prompt for the customer's own coding agent. It adds `serve()`, a Dockerfile and `ratel.yaml`.

`ratel push --ci` adds to `git: { commit, dirty }` the repository, the branch, the pull request, the base commit and the diff (`git diff <base>...<head>`). The push API calls `recordPush` (`web/src/lib/views/repositories/push.ts`) once the version exists. The commit row (`source` `push`) holds the version and the diff. A diff over 512 KiB (half the push API's 1 MiB body) is not kept, and the commit runs every eval. A failure never fails the push. A push of a pull request's head commit queues its waiting before/after at once.

Forks stay out on their own: GitHub gives no secrets to a fork's workflow, so it cannot push.

### The two image sources of the `image` path

An `image` agent gets its image in one of two ways (`code_agents.image_source`, decision build-on-ratel). The wizard's Sandbox step offers both, and `Build on Ratel` is the default when Ratel found a Dockerfile.

- **`Build on Ratel`** (`ratel_build`): Ratel builds the Dockerfile of the agent. It needs no `RATEL_API_KEY` secret and no workflow. Ratel downloads the commit through the App on its own side (no GitHub token goes into a VM), runs `docker build` in a prepare VM of the sandbox provider, then the snapshot and the smoke check of a pushed image. A build starts at the end of the wizard, on each push to the default branch that touches the agent's folder, and for the head commit of a same-repository pull request that touches it. A fork's pull request starts no build. A build has no build secrets and no layer cache. It stops at 20 minutes (`timeout`) and at the organization's daily limit `sandbox_org_source_builds_per_day` (`build_limit_reached`, 50 by default). A failed Dockerfile or smoke check is `build_failed`. After each failure the last ready version stays active. The before/after of the pull request waits for the build of its head commit: the PR comment says that Ratel builds the image, and a failed build gives its reason and a link to the build page.
- **`Build in your CI`** (`ci`): the steps above. Use it for a build that needs private dependencies or build secrets.

### The `simulated` path (A, a Ratel Cloud feature)

Ratel builds a sandbox in which the agent's code runs and its tools answer from simulators. The builder is a feature of Ratel Cloud. The open-source core holds everything around it and reaches the builder and the simulator model through two optional ports (`web/src/lib/contracts/`):

- `SandboxBuilderPort` (`sandbox-builder.ts`): `build(request, tools)`. The request is plain data: the code agent's facts, the commit, up to 20 redacted traces, the limits (5 USD, 25 minutes), the tool names and Ratel's API address. The tools are what the core lends one build: the repository tarball at the commit, VMs of the core's sandbox provider (start, write a file, run a command, delete) and a push key, a project API key that the core makes for this build only. The result is a status (`succeeded`, `failed`, `over_budget`, `timed_out`), a reason, a log, the spend and a note per tool.
- `SimulatorModelPort` (`simulator-model.ts`): `answer({tool, args, schema, description, notes, examples})` gives a result and its usage. `maxUsd` gives the most one answer can cost.

Each port has a contract test (`*.contract.ts`) that every adapter passes and an in-memory fake (`*.fake.ts`) for the core's tests and the demo.

1. **Request** (`builder/service.ts`): a build waits (`waiting_for_traces`) until the linked agent key has 20 traces, then it is `queued` with the job `repository_sandbox_build`. The job runs on its own worker lane (`repository_builds`), because the build's `ratel push` waits for the image build on the builds lane.
2. **The build step** (`builder/build.ts`): the core holds the daily budget, makes the push key and calls `SandboxBuilderPort.build`. Each VM the core lends starts closed to inbound access, reaches only the hosts the builder names and Ratel, ends by itself after the time limit and is never snapshotted. A builder can use only the VMs it started. When the builder returns, in every case, the core deletes the VMs it left and revokes the push key. A builder that does not return within 5 minutes after the time limit ends the build `timed_out`: the core ends the loan the same way, and a late builder can start no VM. The core removes the push key from the log and keeps only the tool notes of the agent's own tools. `over_budget` and `timed_out` both fail the build with `budget_reached`.
3. **Replay** (drain step `simulated_sandbox_builds`): when the pushed version is ready, Ratel replays up to 20 real traces on it. The faithfulness is the share of cases whose tool calls equal production. The build is then `ready`, and its version is recorded on its commit in `repository_commits`.
4. **Simulated tool calls** (`simulators/`, `POST /api/v1/sandbox-runs/<id>/simulate`): a call with the same canonical arguments as a recorded production call gets the recorded result. Else `SimulatorModelPort` answers from the tool's schema, its notes and the 8 nearest recordings. The core holds the budget and records the model call.

**Without the ports** (the open-source edition): `sandboxBuilderAvailable()` is false. The wizard's Sandbox step offers only `Your image`, with the line "Simulated sandboxes are part of Ratel Cloud." `repository_set_sandbox_path` with `simulated`, `sandbox_build_start`, the console's `Build again` and a rebuild of the webhook refuse with `builder_unavailable`, and no build row is made. The simulate route still answers an exact recorded match. Any other call answers HTTP 501 `no_simulator_model`. A project of an open-source install that set `RATEL_CLOUD_API_KEY` and turned Ratel Cloud on uses the simulator of Ratel Cloud (ADR-0015): when Ratel Cloud does not simulate for the key or refuses the key, such a call answers HTTP 403 `ratel_cloud_off`, and when Ratel Cloud does not answer, HTTP 503 `ratel_cloud_unavailable`.

**Rebuilds** (decision rebuild-rule): a push to the default branch builds each `simulated` code agent whose folder it touches. A same-repository pull request builds one only when the link takes pull requests and the pull request changes a dependency manifest or a line that defines a tool in its folder.

**Cost:** the builder and the simulator models are paid by Ratel (`payer` `ratel`). Each is held on a daily budget per organization (`repo_builder`, `tool_simulator`, in `repository_daily_spend`). The open-source edition has no daily budget. The detection model is paid by the customer. (The 2026-11-27 decision was that the customer pays for build VM time. The code does not meter it so.)

**The builder is in Ratel Cloud.** Its model and its model key are Cloud's. The only secret the core gives a build is the push key, which it makes and revokes.

## 3. Change → eval selection

The first rule is pure and explainable. It reads only the diff, and a decision model reads the files it cannot map (see below). It is `selectEvals` in [`web/src/lib/views/repositories/selection/select.ts`](../web/src/lib/views/repositories/selection/select.ts), with tests on fixture diffs. Its caller is the before/after of a pull request (`before-after/check.ts`).

**Inputs, as the before/after gives them:**

- The change: the diff that `ratel push --ci` sent with the head commit. Without it, GitHub's comparison of the base and the head, with the paths only (no changed lines). Without either, every eval runs, and the selection is made again when a diff arrives.
- The evals, each with the tools its rows and its checks name, and its rows.
- The tools: the tools that the evals name.
- No traces.

**The agent's folder:** a file outside the folder of the link's `config_path` touches nothing. In a monorepo, a change to the product website never runs an eval. Inside the folder, the rules and the evals' paths are read relative to it.

**Per file**, the first rule that applies:

1. `ratel.yaml`: a line that names a declared tool changes that tool. Any other line (model, params, input, secrets) changes every run.
2. A build file (Dockerfile, a dependency manifest or lockfile) or a system prompt: changes every run.
3. A prompt file (`**/prompts/**`, `*.prompt.*`): changes the prompt with that file name.
4. Docs, CI and tests: change nothing the agent runs.
5. Any other file: changes each declared tool that its path or its changed lines name. `refundOrder` names `refund_order`. The file is also covered by each eval whose `paths` match it. A file that neither maps is **unmapped**.

**Then:**

- A global change, an unmapped file, or a prompt no eval names runs **every** eval. Missing a regression costs more than a few extra runs.
- Otherwise an eval runs when a changed tool, prompt or path picks it.
- Docs-only changes run nothing (the check is `skipped`).
- A changed tool that no eval uses is named as **untested**.

The rule also names the rows of each eval and the traces to replay (20 at most). The before/after does not use them yet: it runs each selected eval with all its rows, and replays no trace.

Each pick says why ("uses refund_order", "covers src/persona/voice.ts"). The PR comment shows the reasons.

**The decision model, for unmapped files** (`selection/classify.ts`): the rule is a heuristic over names, so code that names no tool (a helper, a client, the agent loop) is unmapped and would run everything. Before that, each unmapped file goes to the decision engine Ratel already uses (`readings/decisions`, OpenAI's Decisions API, also behind match quality, workflow decisions and Tool Picker). It asks one closed question per file, with its changed lines:

- the options are each declared tool, "not the agent" (a website, other tooling) and "code every run goes through";
- an answer at a confidence of 0.8 or more is used, and the summary lists it with its confidence;
- a lower confidence, a refusal, an engine that fails, or no `OPENAI_API_KEY` leaves the file unmapped;
- at most 20 files are asked about per commit, so a large change runs everything anyway;
- the questions are charged to the customer, as Tool Picker's are.

The heuristic stays first because it is free, deterministic and explains itself. The model only reads what the heuristic cannot.

## 4. Where results go

1. **The PR comment** (`before-after/comment.ts`, `post.ts`): one comment per pull request and project, updated in place after each change of state. It shows the verdict, the pass counts before and after, up to 10 changed cases, the reason of each eval, the untested tools, and a link per eval to the compare page (`/project/<id>/evals/experiments/<after>/compare?against=<before>`). It holds names and scores only, never row or trace content.
2. **The `Pull requests` tab of a sandbox** and the MCP tool `pull_request_check_list`: the checks of the project, with their state and why.

The before/after (`repository_before_after`, `before-after/check.ts`):

- The after version is the head commit's. Without a ready one, the check waits (`waiting_image`) for 30 minutes, then times out.
- The before version is the base commit's, else the newest ready version of the default branch.
- A finished run of an eval on the before version is reused.
- A newer head commit of the same pull request supersedes the check (`skipped`).
- The drain step `pull_request_checks` times out, queues again and closes the checks.

## 5. Linking, detection and traces

- **Install and grant** (`setup.ts`, `GET /api/github/setup`): the install link carries a signed `state` (10 minutes). The setup grants the installation to the project only when the person signed in started the install, is a member of the project, and GitHub reports the installation for that person (the OAuth code). The grant holds only the repositories that this person reaches.
- **Link** (`links.ts`, Settings > Repositories, MCP `repository_list`, `repository_link`, `repository_unlink`): an organization admin links a repository of a granted installation (a member is refused, on the console and over MCP). The name and the default branch come from GitHub. A link queues the detection. Unlinking keeps the commits and revokes the CI key.
- **Detection** (`code-agents/`, job `repository_detect`): on link and on each push to the default branch. One agent per project folder with a known agent framework, or with Ratel's `serve()` when no framework is found, at most 10. One Claude call per agent reads its facts: name, entry point, model, prompts, tools. A customer's correction is kept (`code_agent_update`). MCP: `code_agent_list`, `code_agent_update`, `code_agent_redetect`.
- **Agent keys** (`links/`): each code agent is linked to the agent key of its traces by name, tool overlap, model and prompt words, at a score of 0.6 or more. A manual link is never replaced.
- **Trace commits** (`links/trace-commits.ts`, drain step `trace_commits`): a trace with a span that carries `vcs.ref.head.revision` (on the span or its resource) gets that commit (`attribute`). The drain reads the span attribute: it is not a trace property, so a customer's own `commit` key stays theirs. Else Ratel infers it from the stored events (`inferred`): the newest successful deployment before the trace (0.7, or 0.8 when the environments match), else the newest push to the default branch (0.4). The trace page shows the commit.
- **Events** (`events/`, table `github_events`): one normalized row per project and delivery, never the full payload. Kept 90 days (drain step `github_events_sweep`). Read by `listGithubEvents`, the MCP tools `github_event_list` and `github_commit_get` (a commit's message and changed files, from a compare through the installation), the agents' `github` event source (`agent_events`, with `agents` on too), the trace commit inference and "Changes before this alert" on the alert page.

### The Project Agent reacts to pushes and deployments

Only where both flags are on, `agents` and `githubRepositories`:

- **Events:** the drain step `agent_events_collect` turns each stored delivery of a linked repository into an `agent_events` row (`agents/events/sources/github.ts`): `github.push`, `github.pull_request`, `github.deployment`, `github.deployment_status`, and `github.check` for a check suite or a workflow run that failed (a check that passed gives no event). The delivery id is the dedupe key. The source reads the deliveries in the order Ratel received them, from where it stopped (`agent_event_cursors`), at most 500 a pass, so a delivery that comes hours after its event is still read.
- **Routine:** each project gets the system routine `code_change_watch` ("Code change watch", `agents/routines/system/definitions.ts`). It starts a run for the pushes to the default branch of one 15-minute window, and for a deployment status `success`, `failure` or `error`. A push and a deployment both wait a settle time of 15 minutes, so the agent has traces to compare. The deployment statuses of one window count once per commit, environment and outcome: a failure in production is kept beside a success in staging, and the run reports the failed one first (the newest status of each environment counts, so a retry that passed replaces its failure).
- **Triage, with no model:** the run compares the traces since the change with the hour before it (error rate, p95 latency, cost per trace) and reads the alerts that fired since (`routines/system/code-change.ts`). When nothing is notable, or a card already names the change, the run ends with one line and no card. Else the cheap model decides whether the strong model looks.
- **One card per commit:** the card's title starts with `Push <sha7> to <branch>` or `Deployment of <sha7> to <env>`, and its dedupe key is `github:change:<sha>`, for the push and its deployments alike. A deployment of a commit that already has a card makes no run, unless it failed: then its finding updates that card. The card is in the Overview's stack, in the floating agent (Cmd+E) and in `list_agent_cards` / `get_agent_card`. The agent also has the repository MCP tools, such as `github_commit_get`.
- **Demo:** steps 11 and 12 of `web/scripts/demo-github-flow.mts` run this on a push (one card, read through MCP) and on a push with nothing notable (no card). With `DEMO_DATABASE_URL` the demo writes into the Postgres of a local console, so the card shows there.

## 6. Where the customer does it

- **Settings > Repositories** only connects GitHub: the connect card, then two panes (the linked repositories with their code agents, which a person corrects there, and `GitHub connection`). The URL holds the open pane (`?repo=<id>`, `?view=connection`). Before the first build it offers `Build your first simulated agent`.
- **Sandboxes > Create simulated agent** is the wizard at `/project/<id>/sandbox-builds/new/<step>`: `repository`, `agent`, `sandbox`, `build`. The choices are in the query, so a reload and Back keep them. Without a GitHub connection the list shows `Connect GitHub first`, and the setup callback comes back to the wizard. `Build the sandbox` opens the build page `/project/<id>/sandbox-builds/<buildId>`.
- **A sandbox** has the `Pull requests` tab (its checks) and, for a simulated agent, the `Build` section on Versions. The old address `settings/repositories/setup` redirects to the wizard. The MCP tool `repository_setup_status` still gives the steps `connect`, `agents`, `paths`, `ci_key`, `workflow`, `done`.

- `paths`: each code agent gets `image` or `simulated` (`repository_set_sandbox_path`). `simulated` also queues a build.
- `ci_key`: only a repository with an image agent needs a CI key.
- `workflow`: each image agent needs its workflow in the setup pull request.

The writes of the setup (`repository_set_sandbox_path`, `repository_provision_ci_key`, `repository_open_setup_pr`) need a project admin, or a project key with full access over MCP. A support session cannot do them.

## 7. Security

- **Webhooks:** each delivery's `X-Hub-Signature-256` is checked in constant time before its body is parsed. A body over 25 MB (GitHub's cap) answers 413. Without `GITHUB_WEBHOOK_SECRET`, or with the flag off for every organization, the route answers 404. A repository that only flag-off projects link answers like one nobody links. A flag read that fails counts as off. A delivery id that Ratel already handled does nothing. A delivery whose handling failed is released, so GitHub's redelivery runs again.
- **Linking:** a project links only a repository of an installation that GitHub reported for the person who installed it, and only the repositories that this person can push to (or administers). A repository the person can only read is not in the grant. So nobody can claim another organization's repository id. Before each write of the setup (the secret, the branch `ratel/setup`), Ratel checks again that the grant still holds the repository and was made with push access. Ratel keeps no token of the person, so this check reads the stored grant, not GitHub. A CI push does not link: its rows stay in the key's project.
- **Tokens:** installation tokens are minted when needed and kept in memory only, until 5 minutes before they expire. They are never stored in the database, logged or passed to a VM. A failed call becomes a `GitHubAppError` with GitHub's status only.
- **The builder's VMs:** the core lends a build only VMs closed to inbound access, with the outbound hosts the builder names and Ratel, a time to live of the build's limit plus 30 minutes, and no snapshot. A builder cannot use a VM of another build. The core deletes each VM the build left and revokes the build's push key at the end, in every case. The push key never reaches the stored log. Sandbox secrets still reach only the run VMs.
- **Simulator recordings:** tool calls are redacted before they are stored (secret-named keys, secrets in URLs, known key shapes). The builder's cases are redacted the same way.
- **Detection:** a file that can hold a secret (`.env*`, keys, credential files, a file with a private key in it) is never read nor sent to the model.
- **Fork PRs:** ignored. Their code would run with the project's sandbox secrets, such as the model key.
- **Commit text:** a commit title is stored capped at 200 characters and shown as text, never as HTML. A name in the PR comment cannot add Markdown, HTML or a mention.
- **The CI key** (`web/src/lib/views/repositories/setup/`): only a project admin, outside a support session, creates it. Ratel seals it with the repository's public key (a libsodium sealed box) and sets it as the Actions secret `RATEL_API_KEY` through the App. Ratel stores its hash in `api_keys` and its id in `project_repositories.ci_api_key_id`, never the key, and no log line holds it. A second setup rotates: a new key and secret, then the old key is revoked. When GitHub refuses the secret, the new key is revoked.
- **The CI key, more:** two setups at once cannot leave a key that nobody tracks: the link takes the new key id by compare and set, and the loser revokes its own key. Unlinking a repository, or losing its installation, revokes its CI key.
- **The setup pull request:** Ratel writes only the branch `ratel/setup`, never the default branch. While the pull request is open, an update goes on top of its branch without force, so a commit that a person added stays. A config path with characters that a workflow could read as an expression (`${{`) is refused.

## 8. Tables

| Table | Migration |
|---|---|
| `project_repositories`, `repository_commits` | 0082 (setup columns `ci_api_key_id`, `setup_pull_request_url`, `setup_workflows`: 0090) |
| `github_deliveries` | 0083 |
| `project_github_installations` | 0084 |
| `code_agents` | 0085 |
| `trace_commits` | 0086 |
| `code_agent_links` | 0087 |
| `pull_request_checks` | 0088 |
| `tool_simulators`, `tool_recordings`, `sandbox_builds`, `repository_daily_spend` | 0089 |
| `github_events` | 0091 |

## Decided

2026-11-27, Marcello:

- **Repositories:** a project may link several.
- **Pull requests:** same-repository PRs make versions by default.
- **Unmapped changes:** running everything is acceptable. A change outside the agent (the product website) runs nothing: the agent's folder and the decision model handle that.
- **Forks:** pull requests from forks are ignored for now.
- **Selection:** the heuristic first, then the decision engine for what it cannot map.
- **Cost:** the customer pays for build VM time, metered with a scaling limit. (Not what the code does now: see section 2.)

2026-11-29:

- **Build path (app-first):** the customer installs Ratel's App. An agent with a Dockerfile takes the `image` path (the customer's CI runs `ratel push --ci`, and the setup writes the workflow and the key). An agent without one takes the `simulated` path (Ratel's builder).

## Not built yet, and open questions

1. **The builder:** a Ratel Cloud feature behind `SandboxBuilderPort`. The RP-513 demo (`web/scripts/demo-github-flow.mts`) uses the in-memory fakes of the two ports.
2. **Commit status:** `repository_commits.status` does not follow the version. A webhook row stays `queued`, and a pushed row stays `building`. Only a ready simulated build moves its commit to `ready`. The before/after reads the version's own status, so it is not affected (follow-up RP-554).
3. **A simulated agent's pull request with no rebuild:** the rebuild rule reuses the default branch's version, but the before/after waits for a version of the head commit, so the check times out after 30 minutes (follow-up RP-553).
4. **Rows and traces of the selection:** the before/after runs each selected eval with all its rows and replays no trace.
5. **Link settings:** `version_branches`, `pull_requests` and `config_path` keep their defaults. No console or MCP surface changes them.
6. **A GitHub check run** on the commit (pass, fail or neutral) and a version page in the console.
7. **A call graph** from the agent's entry point to each tool, learning which files moved which scores, and evals that a person pins to always run.
8. **Repositories without a `ratel.yaml`:** when a tools or prompts repository changes, which agent version does it rebuild, and against which commit of the agent's repository?
9. **Deploys:** none to staging or prod before Berca's migration ends (2026-11-27 or later).
