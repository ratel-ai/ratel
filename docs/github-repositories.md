# Connect a GitHub repository (design note, RTL-408)

**Status:** agreed with Marcello (2026-11-27). It becomes an ADR when the first phase ships.
**Flag:** `githubRepositories` (`FF_GITHUB_REPOSITORIES`). It is off by default and gates every surface below.
**Comes after:** the eval core (RP-308: sandboxes, `ratel push`, datasets, evals, runs, baseline), which is still in open PRs (#487 → #509 → #518–#522).

## Goal

A project links its GitHub repository. Ratel builds the agent from the code, with no `ratel push` by hand. Each new commit becomes a new version. Ratel works out what changed and runs only the evals, the dataset rows and the past traces that best test that change.

Today a version comes only from `ratel push` of a local Docker image. The push stores the git commit (`sandbox_versions.git_commit`), but nothing reads it.

## The flow

```
GitHub ──push / pull_request──▶ POST /api/v1/github/webhook ──▶ repository_commits (queued)
                                                                        │
                            builder: source tarball → build VM → image  │
                                                                        ▼
                       the push path: prepare VM, smoke check, snapshot → sandbox_versions (ready)
                                                                        │
       compare base...head → diff → selectEvals() → suite run of the chosen evals, rows and traces
                                                                        │
                                       version page (later: a check run and a PR comment)
```

## 1. How Ratel reaches the repository

| Option | For | Against |
|---|---|---|
| **GitHub App** (recommended) | Installed per repository, with narrow permissions. Its installation tokens last one hour and are minted when needed, so none is stored. Webhooks come with it. It acts as a bot, not as a person, so it keeps working when someone leaves. Checks and PR comments come later with the same install. | A self-hosted deployment has to create its own App. One-time setup. |
| OAuth App | Simple sign-in. | A person's token with the broad `repo` scope. It stops working when that person leaves. Webhooks are separate. |
| Fine-grained token | Nothing to install. | A long-lived secret for each project, which expires and is renewed by hand. No webhooks. |

**Recommended:** a GitHub App, set up the way Slack is today. Cloud supplies Ratel's App through an edition port. The open-source edition reads its own App from config (`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`).

Permissions:

- **Now:** Metadata read, Contents read, Pull requests read.
- **Later:** Checks write and Pull requests write, for the results on the PR.

**Webhooks:**

- `push` and `pull_request` (`opened`, `synchronize`, `reopened`, `ready_for_review`) make versions.
- `installation` and `installation_repositories` keep the links true when access is removed.

**Which commits make versions:**

- The head commit of a push to the default branch, plus the branch patterns the link lists (`release/*`).
- The head commit of a pull request from the same repository, compared with its base.
- A pull request from a fork is ignored: not recorded, not built, not run (decided 2026-11-27).
- Tags, deleted branches and every other event are ignored.
- One commit is one version, whether a push or a pull request named it.
- Same-repository PRs make versions by default. Later, a link will say which branches run and how automatically (on every push, or on request).

**Repositories per project:** several (decided 2026-11-27). A push from CI (`ratel push --ci`) records its commit inside the key's project only: the repository id it sends is a claim, and a push never makes or confirms a link. Only the App's installation check links a repository (see Security). An agent, its tools and its prompts may each live in their own repository. Each link has its own `configPath`, and a monorepo can link the same repository from several projects. How a commit to a repository that holds no `ratel.yaml` (a tools library) rebuilds the agent is an open question.

## 2. How the agent is built from source

| Option | For | Against |
|---|---|---|
| **A. Our builder on the sandbox VMs** (recommended) | Nothing to set up in the customer's repository. It reuses the VM provider, the prepare VM, the smoke check and the snapshot of #487. | A build costs VM time. A build that needs private registries or secrets needs more work. |
| B. GitHub Actions runs `ratel push` | It works today, with no new infrastructure. Build secrets stay in the customer's CI. GitHub already keeps secrets from fork PRs. | It needs a workflow file and a Ratel key in their repository secrets. It is not "connect and go". |
| C. Pull from a registry (GHCR, ECR) | No build at all. | Registry credentials for each project, and the customer must already publish images. |

**Decided (2026-11-29, app-first):** the GitHub App first. The customer installs Ratel's App and Ratel builds from source (A), with a simulated environment when the repository has no image. B lands its commit record first, because it needs no App, and stays as the escape hatch for builds that need secrets. C comes later, if someone asks for it. (The 2026-11-27 decision was B first, then A.)

### B, `ratel push` from GitHub Actions (lands first, the escape hatch)

B needs no GitHub App, no webhook and no builder. The CI already has the checkout, so it sends what changed itself:

```yaml
# .github/workflows/ratel.yml in the customer's repository (proposed; `--ci` is new in the CLI)
name: Ratel
on:
  push:
    branches: [main]
  pull_request:
jobs:
  push:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # the base commit, for the diff
      # install the ratel CLI (ratel-sdk)
      - run: ratel push --ci
        env:
          RATEL_API_KEY: ${{ secrets.RATEL_API_KEY }}
```

`ratel push --ci` reads the GitHub Actions environment. It adds these to today's `git: { commit, dirty }`:

- **Repository:** `GITHUB_REPOSITORY_ID` and `GITHUB_REPOSITORY`.
- **Branch:** `GITHUB_HEAD_REF` for a pull request, `GITHUB_REF_NAME` for a push.
- **Pull request:** from the event payload, the PR number, its head commit (not `GITHUB_SHA`, which is the merge commit) and its base commit.
- **Push:** the `before` commit from the event payload.
- **The diff:** `git diff <base>...<head>`, up to 512 KiB (half the push API's 1 MiB body).

On the platform, the push API calls `recordPush` (`web/src/lib/views/repositories/push.ts`) through its `recordCommit` dependency once the version exists, with the body's whole `git`, behind the flag, and never fails the push. The commit row (`source` `push`) holds the version and the diff, and the selection reads that diff. A diff over the cap, or none, runs every eval.

Forks stay out on their own: GitHub gives no secrets to a fork's workflow, so it cannot push. Branches and how automatic it is are the customer's workflow for now (its `on:`).

**Estimate:** about 2–3 days. That covers the CLI flag (ratel-sdk), the push API calling `recordPush`, the workflow template in the docs, and the selection run on a pushed version (RTL-413).

### A, our builder (the product, built next with the App)

**Estimate:** about two weeks for one person, on top of #487's VM port. The work is:

- the GitHub App (install, the JWT and installation tokens);
- fetching the tarball and getting it into the build VM;
- the build VM's lifecycle, limits and metering;
- build logs.

The hard part is the long tail:

- **Speed:** a cold `docker build` without a layer cache. The live run already measured about 3 minutes for a push, prepare and smoke check, before any build.
- **Private dependencies:** private registries and git submodules.
- **Monorepos:** a build context bigger than the agent's folder.
- **Architecture:** the VM's architecture against the customer's images.

The builder for A:

1. The Ratel server fetches the source tarball at the commit (`GET /repos/{o}/{r}/tarball/{sha}`) with an installation token. The token never enters a VM.
2. A **build VM** gets the tarball and runs `docker build` with the link's `configPath` and its Dockerfile. It gets no secret, takes no snapshot, has an outbound allow-list limited to package registries, and has a time and size cap.
3. `docker save` produces the image. From there it is the push path of #487: a prepare VM loads the image and saves the snapshot, and a smoke VM checks it.
4. The commit row moves `queued` → `building` → `ready` (with its `sandbox_version_id`) or `failed` (with the build log).

This keeps the rule of RP-391 (no snapshot of a VM that saw a secret) without a new exception.

**Cost:** the customer pays for build VM time (decided 2026-11-27). It is metered as their usage, with a plan limit that scales, alongside `sandbox_vm_starts_per_day`.

## 3. Change → eval selection

The first rule is pure and explainable. It reads only the diff, and a decision model reads the files it cannot map (see below). It is `selectEvals` in [`web/src/lib/views/repositories/selection/select.ts`](../web/src/lib/views/repositories/selection/select.ts), with tests on fixture diffs.

**Inputs:**

- The unified diff from base to head, from GitHub's compare API in diff format. A push compares with the branch's previous head, and a PR with its base.
- The tools the version declares, from its `ratel.yaml`.
- Each eval, with the tools it exercises (its rows' expected calls, the checks that name a tool, and its traces' calls), and optionally the prompts and paths it covers.
- Recent traces, with the tools they called.

**The agent's folder:** a file outside the folder of the link's `ratel.yaml` touches nothing. In a monorepo, a change to the product website never runs an eval. Inside the folder, the rules and the evals' paths are read relative to it.

**Per file**, the first rule that applies:

1. `ratel.yaml`: a line that names a declared tool changes that tool. Any other line (model, params, input, secrets) changes every run.
2. A build file (Dockerfile, a dependency manifest or lockfile) or a system prompt: changes every run.
3. A prompt file (`**/prompts/**`, `*.prompt.*`): changes the prompt with that file name.
4. Docs, CI and tests: change nothing the agent runs.
5. Any other file: changes each declared tool that its path or its changed lines name. `refundOrder` names `refund_order`. The file is also covered by each eval whose `paths` match it. A file that neither maps is **unmapped**.

**Then:**

- A global change, an unmapped file, or a prompt no eval names runs **every** eval and row. Missing a regression costs more than a few extra runs.
- Otherwise an eval runs when a changed tool, prompt or path picks it.
  - When a tool picks it, only the rows that use that tool run.
  - When a prompt or a path picks it, all its rows run.
- Docs-only changes run nothing.
- A changed tool that no eval uses is named as **untested**: a gap the page shows.
- The traces to replay are the recent ones that called a changed tool, 20 at most.

Each pick says why ("uses refund_order", "covers src/persona/voice.ts"). The version page shows the reasons.

**The decision model, for unmapped files** (`selection/classify.ts`): the rule is a heuristic over names, so code that names no tool (a helper, a client, the agent loop) is unmapped and would run everything. Before that, each unmapped file goes to the decision engine Ratel already uses (`readings/decisions`, OpenAI's Decisions API, also behind match quality, workflow decisions and Tool Picker). It asks one closed question per file, with its changed lines:

- the options are each declared tool, "not the agent" (a website, other tooling) and "code every run goes through";
- an answer at a confidence of 0.8 or more is used, and the summary lists it with its confidence;
- a lower confidence, a refusal, an engine that fails, or no `OPENAI_API_KEY` leaves the file unmapped;
- at most 20 files are asked about per commit, so a large change runs everything anyway;
- the questions are charged to the customer, as Tool Picker's are.

The heuristic stays first because it is free, deterministic and explains itself. The model only reads what the heuristic cannot.

**Later:** a call graph from the agent's entry point to each tool, spans and code paths (a call graph from the agent's entry point to each tool), learn which files moved which scores, and let a person pin evals that always run.

## 4. Where results go

1. **First, the Ratel version page:** the commit, what changed, the evals chosen with their reasons, and the results against the baseline.
2. **Later, a GitHub check run on the commit:** pass, fail or neutral, with a link to the page.
3. **Later, a PR comment** that is updated in place, never one comment per push.

## 5. Security

- **Webhooks:** each delivery's `X-Hub-Signature-256` is checked in constant time before its body is parsed. A body over 25 MB (GitHub's cap) answers 413. Without `GITHUB_WEBHOOK_SECRET`, or with the flag off for every organization, the route answers 404. A repository that only flag-off projects link answers like one nobody links.
- **Linking:** only a project admin links a repository, and only one that the App's installation reaches. Ratel checks this with an installation token when the link is made, so nobody can claim another organization's repository id. A CI push does not link: its rows stay in the key's project.
- **Tokens:** installation tokens are minted per use and never stored, logged or passed to a VM.
- **Builds:** no secrets, no snapshot, a registry-only outbound allow-list, and time and size caps. Sandbox secrets still reach only the run VMs, as in #487.
- **Fork PRs:** ignored. Their code would run with the project's sandbox secrets, such as the model key.
- **Commit text:** a commit title is stored capped at 200 characters and shown as text, never as HTML.

## 6. What the foundations PR lays (draft, no merge, no deploy)

- **Flag:** `githubRepositories` (`FF_GITHUB_REPOSITORIES`), off by default.
- **Table `project_repositories`:** the repositories a project links, one row each. It holds the GitHub repository id, the installation, the default branch, the version branch patterns, whether PRs make versions, and the path of `ratel.yaml`.
- **Table `repository_commits`:** one row per commit that makes a version. It holds the base it compares with, the status, and `sandbox_version_id`, a foreign key to `sandbox_versions` (set to null when the version is deleted).
- **Route `POST /api/v1/github/webhook`:** verifies the delivery, reads push and pull_request, decides per project, and records the commit only for projects with the flag on.
- **`selectEvals`:** the first selection rule, with fixture diffs, scoped to the agent's folder.
- **`selectEvalsWithModel`:** the decision engine reads the files the rule leaves unmapped.
- **`recordPush`** (phase 1): records a commit `ratel push --ci` built, with its version and its diff (`source`, `diff` and `diff_truncated` on `repository_commits`). `selectForCommit` runs every eval when the diff is unknown or too large.

**Not in it yet:**

- The App install and link flow, in the console and over MCP.
- The builder.
- The compare-API fetch.
- The adapter from eval definitions to `EvalTarget`.
- The version page.

## Decided (2026-11-27, Marcello)

- **Cost:** the customer pays for build VM time, metered with a scaling limit.
- **Repositories:** a project may link several.
- **Pull requests:** same-repository PRs make versions by default. Which branches run, and how automatically, becomes configurable later.
- **Unmapped changes:** running everything is acceptable. A change outside the agent (the product website) runs nothing: the agent's folder and the decision model handle that.
- **Forks:** pull requests from forks are ignored for now.
- **Selection:** the heuristic first, then the decision engine for what it cannot map.
- **Build path:** the GitHub App first (decision app-first): the customer installs Ratel's App on the repositories, and Ratel builds from source (A). B (GitHub Actions running `ratel push --ci`, no App needed) stays as the path for teams that keep their own CI. Its commit record lands first because it needs no App.

## Open questions

1. **Repositories without a `ratel.yaml`:** when a tools or prompts repository changes, which agent version does it rebuild, and against which commit of the agent's repository?
2. **Deploys:** none to staging or prod before Berca's migration ends (2026-11-27 or later).
