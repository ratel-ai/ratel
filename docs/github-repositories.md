# Connect your GitHub repositories

Link a project to the GitHub repositories of your agents. Ratel then:

- finds the agents in your code (their model, prompts and tools) and links them to the agents that
  send traces;
- finds the MCP servers that your code provides (TypeScript and Python)
  and links each one to the server that sends traces;
- records the commit behind each trace, so a trace page shows the code that produced it;
- turns a commit into a sandbox version, built by Ratel from your Dockerfile or by your own CI;
- gives each pull request a before/after of the evals that the change touches, as one comment on the
  pull request;
- keeps the GitHub events of the linked repositories (pushes, pull requests, deployments, checks)
  for 90 days, for the trace pages, the alerts and the MCP tools.

Ratel reaches GitHub through a GitHub App that **you** own. On a self-hosted install, you create
it once for the install. Each project then installs it on the repositories it needs.

The file-by-file detail is in
[`web/src/lib/views/repositories/README.md`](../web/src/lib/views/repositories/README.md).

## Before you start

| Need | Why |
|---|---|
| `RATEL_SECRET_KEY` (32 or more characters, `openssl rand -hex 32`) | Ratel keeps the App's private key and secrets sealed with it. Not needed when you set the `GITHUB_*` variables yourself. |
| `APP_PUBLIC_URL` | The address that GitHub calls (webhook) and sends people back to (setup). Without it, Ratel uses `BASE_URL`. On `localhost`, see [Receive webhooks on localhost](#receive-webhooks-on-localhost). |
| A proxy rule, behind a login | GitHub's webhook comes to `/api/v1/github/webhook`, which must pass without the login. A proxy that lets `/api/v1` through (as `install.sh --access public` does) needs no other rule. `/api/github/setup` is a page that the person's browser opens, so it keeps the login. |
| An organization admin in Ratel | Only an admin creates the App and links repositories. |

## 1. Create your GitHub App

**Local development without an App:** set `GITHUB_APP_FAKE=1` (never in production). It puts an in-memory GitHub behind the console. `Connect GitHub` installs it at once, and it holds one repository, `ratel-demo/support-agents`, the demo repository of `web/scripts/demo-github-flow.mts`. `GITHUB_APP_FAKE_CHECKOUTS=/path/a,/path/b` adds git checkouts of this machine, at their last commit. What it is given (pull requests, secrets) lives in the server's memory until a restart.

### With one click (recommended)

1. Open a project, then **Settings › Repositories**.
2. Optional: type the GitHub organization that will own the App. Leave it empty to create the App
   on your own GitHub account.
3. Click **Create GitHub App**. GitHub opens its "Create GitHub App" page with everything filled
   in: the name, the permissions, the events and the addresses of this install. You can change the
   name.
4. Click **Create GitHub App** on GitHub. GitHub sends you back to Ratel, and Ratel stores the App's
   id, private key and secrets, sealed with `RATEL_SECRET_KEY`.
5. Continue with [2. Connect GitHub](#2-connect-github-and-link-repositories).

The page says what is missing when the button cannot work: no `RATEL_SECRET_KEY`, or you are not an
admin.

### By hand, with environment variables

Create the App yourself in GitHub (**Settings › Developer settings › GitHub Apps › New GitHub App**)
with the settings below, then set these variables and restart Ratel:

| Variable | From GitHub |
|---|---|
| `GITHUB_APP_ID` | The App ID. |
| `GITHUB_APP_SLUG` | The App's URL name: `https://github.com/apps/<slug>`. |
| `GITHUB_APP_PRIVATE_KEY` | A private key that you generate (PEM; `\n` escapes are read as new lines). |
| `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | The App's client ID, and a client secret that you generate. |
| `GITHUB_WEBHOOK_SECRET` | The webhook secret that you choose. |

Each variable that is set wins over the App created with the button. Without the webhook secret,
Ratel answers 404 to GitHub's webhooks.

**App settings** (`<base>` is your `APP_PUBLIC_URL`):

- Homepage URL: `<base>`.
- Callback URL: `<base>/api/github/setup`, with **Request user authorization (OAuth) during
  installation** on.
- Setup URL: `<base>/api/github/setup`, with **Redirect on update** on. Then GitHub's **Configure**
  of an installation that exists also sends the person back, so a second Ratel organization can
  connect it. An App created with the button has it on. For an App made before, turn it on in the
  App's settings.
- Webhook URL: `<base>/api/v1/github/webhook`, active, with your webhook secret.
- Where can this App be installed: only on this account is enough for one organization.

**Repository permissions:**

| Permission | Why |
|---|---|
| Metadata: read | Always required. |
| Contents: read and write | Read the files, the tarball and the comparison at a commit. Write the branch `ratel/setup`. |
| Pull requests: read and write | Open the setup pull request. Write the before/after comment. |
| Workflows: read and write | GitHub refuses a commit that changes `.github/workflows/` without it. |
| Secrets: read and write | Set the Actions secret `RATEL_API_KEY` for your CI. |
| Deployments: read | The `deployment` and `deployment_status` events. |
| Actions: read | The `workflow_run` event. |
| Checks: read | The `check_suite` event. |

Without a write permission, each setup step that needs it answers "GitHub refused the change".

**Subscribe to events:** Push, Pull request, Pull request review, Release, Deployment, Deployment
status, Workflow run, Check suite and Repository. GitHub always sends the installation events to an
App.

## 2. Connect GitHub and link repositories

The GitHub connection is for the whole Ratel organization: connect an installation once, from any
project, and each project of the organization sees it. Each project links its own repositories.

1. In **Settings › Repositories**, click **Connect GitHub**.
2. On GitHub, pick the account and the repositories, then install. GitHub lists your GitHub
   accounts and organizations, not your Ratel organizations. Where the App is already installed,
   GitHub shows **Configure**: pick it, that is fine. Save, and GitHub sends you back to Ratel.
3. Ratel opens the **Link repositories** step. It lists the repositories of the organization's
   installations that the people who connected them can push to. Click **Link** on each repository
   of this project. Ratel then opens the repository and finds its agents: reload after a minute or
   two to see them.

**Use an existing installation** does the same without GitHub's install page: GitHub asks you to
authorize the App, then Ratel lists the installations of the App that your GitHub account can
access. Click **Connect** on one. Use it when the App is already installed, for example for a
second Ratel organization.

Linking reads the repository's name and default branch, and starts the agent detection. Several
projects can link the same repository (a monorepo); each link reads its own `ratel.yaml` folder.

Ratel connects an installation only when GitHub lists it for the signed-in person, with that
person's own authorization; an `installation_id` in the address is never enough. It holds only the
repositories that this person can push to. A second person who connects the same installation adds
the repositories they can push to. Nobody can link another organization's repository by its id.

**Disconnect** (an organization admin, in **GitHub connection**, or the MCP tool
`repository_disconnect_installation`) takes an installation away from the organization. Ratel
refuses while a project of the organization links a repository through it, and names those
projects: unlink the repositories there first. Removing a project never removes the organization's
connection. Uninstalling the App on GitHub removes the installation and its links in every
organization.

## 3. Turn commits into versions

Each agent that Ratel finds gets one of two sandbox paths. **Sandboxes › Create simulated agent**
walks you through it.

- **Your image.** The agent has a Dockerfile.
  - **Build on Ratel** (default): Ratel downloads the commit through the App and builds the
    Dockerfile on your sandbox provider. A push to the default branch, and a pull request from the
    same repository, that change the agent's folder start a build. A build has no build secrets and
    stops after 20 minutes. Then its log keeps the output so far, and its reason names the slowest
    step.
  - **Build in your CI:** your GitHub Actions run `ratel push --ci` on each commit. Ratel sets the
    Actions secret `RATEL_API_KEY` and opens a pull request from `ratel/setup` with the workflow.
    Use it when the build needs private dependencies or build secrets.
- **Simulated.** Ratel builds a sandbox in which the agent's tools answer from recorded calls. The
  builder is a Ratel Cloud service: see
  [Ratel Cloud services](self-hosting/integrations.md#ratel-cloud-services). Without it, the wizard
  offers only **Your image**.

Sandboxes need a VM service: see [Sandboxes](self-hosting/integrations.md#sandboxes).

A pull request from a fork is ignored: its code would run with the project's sandbox secrets.

## 4. Before/after on pull requests

For each pull request from the same repository, Ratel:

1. reads what changed (the diff that `ratel push --ci` sent, else GitHub's comparison);
2. picks the evals that the change touches. A file outside the agent's folder touches nothing, docs
   touch nothing, and a change that Ratel cannot map runs every eval. Only the evals of the
   sandbox of the head commit's version count, and the evals with no sandbox. With none, the check
   is skipped;
3. runs each picked eval on the version before (the base commit's, else the newest of the default
   branch) and after (the head commit's). Both are versions of the same sandbox. With **Build on
   Ratel**, it waits for the builds of all agents that the pull request touches;
4. writes one comment on the pull request, updated in place: the verdict, the pass counts, the mean
   cost and the median time of a trial before and after, up to 10 changed cases with the reason of
   each eval, the tools that no eval tests, and a link to each comparison in Ratel.

Ratel comments only when the change changes an agent that it found. In a repository in which it found
no agent at all, it comments when an image of the head commit arrived and at least one eval runs on
it. The other pull requests get none. A comment always gets an end: when no eval runs in the end, it
says why. When a newer commit has nothing to say, the comment shows the end of the commit before.

A trial is one run of the agent on one case. **Mean cost** is the mean of the trials, as the agent
reports it (`usage.costUsd` of its answer). The cost of the judges is not in it. **Median time** is
the median of the trials. A trial with no reported cost, or with no time because it did not start,
timed out or ended with an error, is counted apart. Then the comment says how many, and gives no
difference in percent. Both figures read only the cases that are
in the two runs with the same scorers. An eval with a matrix has no one cost or time: the comment
says how many variants it has, and links the run page. The figures do not change the verdict.

A run on the version before is used again when it measured the same thing: the same params, variants,
trials and dataset, with no added rows and no other scorers or prompts. So the run that your workflow
makes on the default branch (`ratel eval run`) saves a run of the check.

A check waits 30 minutes for the image of the head commit. Then it times out. This is normal when
your workflow sends images only for some files (a `paths` filter). When the image comes later, the
check starts again, if its commit is still the newest one of the pull request. A check that ended in
another way does not start again.

A run that names a sandbox and no version never uses code that is not merged. It takes the newest
ready version of the default branch, or of a push that names no branch (`ratel push` without
`--ci`). This is true for an eval run, `ratel run`, the API and the MCP tools. A version of a pull
request or of another branch runs only in the check of its pull request, or when a run gives its id.
The **Versions** tab marks it. It stays marked after the merge: the push to the default branch makes
its own version. **Build on Ratel** builds a commit one time: when the default branch moves to the
same commit (a fast-forward), its version becomes one of the default branch. Ratel knows the default
branch from the linked repository. With no link, only the versions of pull requests are kept out.

The comment holds names, scores, costs and times only, never the content of a row or a trace. Each
person who can read the pull request can read them. The checks of a sandbox are also in its
**Pull requests** tab.

## Receive webhooks on localhost

GitHub must reach the webhook URL. A `localhost` install has no public address, so you need a
forwarder while you test. When you create the App with the button on `localhost`, its webhook
starts **inactive**, because GitHub refuses a local address. Turn it on after step 3 below.

Without webhooks, linking and detection still work. Commits, rebuilds, the before/after and the
kept events need them.

### With smee.io

1. Open <https://smee.io> and click **Start a new channel**. Copy the channel URL.
2. Run the client, pointed at your install:

   ```sh
   npx smee-client --url https://smee.io/<channel> --target http://localhost:3000/api/v1/github/webhook
   ```

3. In GitHub, open the App's settings (**Settings › Developer settings › GitHub Apps › your App**).
   Set **Webhook URL** to the channel URL, check **Active**, and save.

smee.io keeps the signature header, so Ratel checks each delivery as usual. Anyone with the channel
URL can read the deliveries: use it for tests only.

### With ngrok

1. Start a tunnel to the install:

   ```sh
   ngrok http 3000
   ```

2. Set the App's **Webhook URL** to `https://<your-ngrok-host>/api/v1/github/webhook`, check
   **Active**, and save.

With ngrok you can also set `APP_PUBLIC_URL` to the ngrok address, so the setup page and the PR
comment links use it. When the address changes, update the App's URLs too.

### Check a delivery

In the App's settings, **Advanced › Recent Deliveries** shows each delivery and Ratel's answer:

| Answer | Meaning |
|---|---|
| 202 | Ratel took the delivery. |
| 401 | The signature does not match: the webhook secret in GitHub is not the one Ratel has. |
| 404 | No webhook secret on the install. |
| 413 | The body is over 25 MB. |

You can redeliver a delivery from there. Ratel handles each delivery id once.

## Security

- **Webhooks:** each delivery's `X-Hub-Signature-256` is checked before its body is read.
- **Tokens:** Ratel mints a short-lived installation token when it needs one and keeps it in memory
  only. It never stores, logs or passes a GitHub token to a VM.
- **Secrets at rest:** the App's private key, client secret and webhook secret are sealed with
  `RATEL_SECRET_KEY` when you create the App with the button.
- **Your code:** detection never reads a file that can hold a secret (`.env*`, keys, credential
  files, a file with a private key in it).
- **The CI key:** Ratel sets `RATEL_API_KEY` in your repository's Actions secrets, sealed with the
  repository's public key, and stores only its hash. A new setup rotates it; unlinking revokes it.
- **The setup pull request:** Ratel writes only the branch `ratel/setup`, never your default branch,
  and never force-pushes.
- **Forks:** pull requests from forks are ignored.

## Limits

- The branch patterns that make versions, the pull request switch and the `ratel.yaml` path of a
  link keep their defaults (the default branch, on, `ratel.yaml`). No screen changes them yet.
- A pull request of a simulated agent that needs no rebuild waits for a version of its head commit,
  and its before/after times out after 30 minutes.
- A check compares the versions of one sandbox. When the head commit of a pull request makes images
  for more than one sandbox, the check runs for the newest one with evals that the change
  touches. When an image with no such eval is ready before the other image comes, the check is
  skipped.
- The before/after runs each picked eval with all its rows. It does not replay traces yet.
- Ratel does not post a GitHub check run yet: the result is the pull request comment.
