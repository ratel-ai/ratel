import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { scriptsForOwner } from "./ci-filters.mjs";

const ciWorkflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const nightlyWorkflow = readFileSync(new URL("../.github/workflows/nightly.yml", import.meta.url), "utf8");
const imageWorkflow = readFileSync(new URL("../.github/workflows/image.yml", import.meta.url), "utf8");
const evalsWorkflow = readFileSync(new URL("../.github/workflows/evals.yml", import.meta.url), "utf8");
const dockerfile = readFileSync(new URL("../web/Dockerfile", import.meta.url), "utf8");
const composeFiles = ["docker-compose.yml", "docker-compose.build.yml"].map((file) =>
  readFileSync(new URL(`../${file}`, import.meta.url), "utf8"),
);
const prTitleWorkflow = readFileSync(
  new URL("../.github/workflows/pr-title.yml", import.meta.url),
  "utf8",
);

test("main push path filtering checks out the repository first", () => {
  const changesJob = jobBody(ciWorkflow, "changes");
  const checkout = changesJob.indexOf("uses: actions/checkout@");
  const pathsFilter = changesJob.indexOf("uses: dorny/paths-filter@");

  assert.notEqual(checkout, -1, "changes job must check out the repository");
  assert.ok(checkout < pathsFilter, "checkout must run before paths-filter");
});

// workflow-contracts runs in the changes job on every ready PR, so a workflow-only edit
// still exercises these assertions.
test("changes job runs workflow-contracts and ci-filters tests", () => {
  const body = jobBody(ciWorkflow, "changes");
  assert.match(body, /scripts\/workflow-contracts\.test\.mjs/);
  assert.match(body, /scripts\/passed-legs\.test\.mjs/);
  assert.match(body, /scripts\/ci-filters\.test\.mjs/);
});

test("changes job runs the tests of the denied-strings check", () => {
  const body = jobBody(ciWorkflow, "changes");
  assert.match(body, /scripts\/denied-strings\/scan\.test\.mjs/);
  assert.match(body, /scripts\/denied-strings\/check\.test\.mjs/);
});

test("denied-strings runs on every ready pull request, with the history, and gates ci-gate", () => {
  const body = jobBody(ciWorkflow, "denied-strings");
  assert.match(body, /\n {4}needs: changes\n/);
  assert.doesNotMatch(body, /\n {4}if:/);
  assert.match(body, /fetch-depth: 0/);
  assert.match(body, /DENIED_STRINGS: \$\{\{ secrets\.DENIED_STRINGS \}\}/);
  assert.match(body, /run: node scripts\/denied-strings\/check\.mjs\n/);
  assert.ok(jobBody(ciWorkflow, "ci-gate").includes("denied-strings"));
});

// A runner prints the environment and the command of a step in its log, and an expression in a
// script is a shell injection. The check reads the pull request texts from the event file.
test("denied-strings puts no pull request text in its environment or its command", () => {
  const body = jobBody(ciWorkflow, "denied-strings");
  const expressions = [...body.matchAll(/\$\{\{([^}]*)\}\}/g)].map((m) => m[1].trim());
  assert.deepEqual(expressions, ["secrets.DENIED_STRINGS"]);
});

test("dependency-scan runs on lockfile changes and gates ci-gate", () => {
  const body = jobBody(ciWorkflow, "dependency-scan");
  assert.match(body, /needs\.changes\.outputs\.lockfiles == 'true'/);
  assert.match(body, /--ignore-unfixed/);
  assert.ok(jobBody(ciWorkflow, "ci-gate").includes("dependency-scan"));
});

test("platform-compose scans the image it built, pinned by digest", () => {
  const body = jobBody(ciWorkflow, "platform-compose");
  assert.match(body, /image --scanners vuln/);
  assert.match(body, /aquasec\/trivy:[\d.]+@sha256:[0-9a-f]{64}/);
});

// Beside the Next build, the export of the demo image slows it by 30 s.
test("platform-quick-start builds the demo image from this checkout, after the app images", () => {
  const body = jobBody(ciWorkflow, "platform-quick-start");
  const app = body.indexOf("docker compose build --build-arg SKIP_TYPECHECK=1 web worker\n");
  const demo = body.indexOf("docker compose --profile demo build demo ");
  assert.notEqual(app, -1);
  assert.ok(app < demo && demo < body.indexOf("docker compose --profile demo run --rm demo\n"));
});

// A shard index without a matching total would skip or repeat test files.
for (const [name, workflow, job] of [
  ["platform-test", ciWorkflow, "platform-test"],
  ["the nightly run", nightlyWorkflow, "test"],
]) {
  test(`${name} runs every shard of one total`, () => {
    const body = jobBody(workflow, job);
    const shards = body.match(/shard: \[([\d, ]+)\]/)[1].split(",").map(Number);
    assert.deepEqual(shards, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.ok(body.includes(`name: ${job} (\${{ matrix.shard }}/10)\n`));
    assert.match(body, /TEST_SHARD: \$\{\{ matrix\.shard \}\}\/10\n/);
    assert.match(body, /run: pnpm --filter @ratel\/platform test:ci\n/);
  });
}

// With TEST_NIGHTLY_DIR, the run has no time limits and includes the nightly lane.
test("only the nightly run includes the nightly lane", () => {
  assert.match(jobBody(nightlyWorkflow, "test"), /TEST_NIGHTLY_DIR: /);
  assert.doesNotMatch(ciWorkflow, /TEST_NIGHTLY_DIR/);
});

test("the nightly run is scheduled, and starts for no push and no pull request", () => {
  const triggers = nightlyWorkflow.match(/^on:\n((?: {2}.*\n)+)/m)[1];
  assert.match(triggers, /^ {2}schedule:\n {4}- cron: "[\d*\/, -]+"\n/m);
  assert.doesNotMatch(triggers, /push|pull_request/);
});

// A job that is cancelled or out of time leaves no result, so the report must run and say so.
test("the nightly report runs after any end of the tests, and opens an issue for main only", () => {
  const body = jobBody(nightlyWorkflow, "report");
  assert.match(body, /\n {4}needs: test\n {4}if: always\(\)\n/);
  assert.match(body, /TEST_RESULT: \$\{\{ needs\.test\.result \}\}\n/);
  assert.match(body, /nightly-report\.mjs results 10 coverage\n/);
  assert.match(body, /\$\{\{ github\.ref == 'refs\/heads\/main' && '--issue' \|\| '' \}\}/);
  assert.match(body, /issues: write\n/);
  assert.equal(nightlyWorkflow.match(/: write/g).length, 1, "one job writes, and only issues");
  assert.match(jobBody(nightlyWorkflow, "test"), /timeout-minutes: \d+\n/);
});

test("a failed night on main tells Slack, also when the report itself fails", () => {
  const body = jobBody(nightlyWorkflow, "report");
  assert.match(
    body,
    /if: always\(\) && github\.ref == 'refs\/heads\/main' && \(needs\.test\.result != 'success' \|\| failure\(\)\)\n/,
  );
  assert.match(body, /SLACK_WEBHOOK_URL: \$\{\{ secrets\.NIGHTLY_SLACK_WEBHOOK_URL \}\}\n/);
});

// Without the preload, a test file can lose the end of its report, and its tests are in no count.
test("each step that tests a package keeps the whole report of each test file", () => {
  const steps = `${ciWorkflow}\n${nightlyWorkflow}`
    .split(/^ {6}- /m)
    .filter((step) => /--test-force-exit|pnpm --filter \S+ test(:ci)?$/m.test(step.replace(/^ *#.*$/gm, "")));
  assert.ok(steps.length > 0);
  for (const step of steps) {
    assert.match(step, /NODE_OPTIONS: --import=\$\{\{ github\.workspace \}\}\/web\/scripts\/report-before-exit\.mjs\n/);
  }
});

// Without a limit, a test that hangs holds its runner for the 6 hours that GitHub allows.
test("each job that runs tests has a time limit of 30 minutes or less", () => {
  for (const workflow of [ciWorkflow, nightlyWorkflow]) {
    const jobs = [...workflow.matchAll(/^ {2}([a-z][a-z0-9-]*):\s*$/gm)]
      .map((m) => m[1])
      .map((job) => [job, jobBody(workflow, job).replace(/^ *#.*$/gm, "")])
      .filter(([, body]) => /node --test|--test-force-exit|pnpm .* test(:ci)?$/m.test(body));
    assert.ok(jobs.length > 0);
    for (const [job, body] of jobs) {
      const limit = body.match(/^ {4}timeout-minutes: (\d+)$/m);
      assert.ok(limit && Number(limit[1]) <= 30, `${job} must set timeout-minutes`);
    }
  }
});

const COMPOSE_JOBS = ["platform-compose", "platform-quick-start"];

test("the compose jobs build from source through the override", () => {
  for (const job of COMPOSE_JOBS) {
    assert.match(jobBody(ciWorkflow, job), /COMPOSE_FILE: docker-compose\.yml:docker-compose\.build\.yml\n/, job);
  }
});

test("each image job starts on a compose change, with a time limit", () => {
  for (const job of ["platform-image", ...COMPOSE_JOBS]) {
    const body = jobBody(ciWorkflow, job);
    assert.ok(body.includes(startsOn("compose", job)), job);
    assert.match(body, /^ {4}timeout-minutes: \d+$/m, job);
  }
});

// The published images are for both platforms: each one is built and started before a merge.
test("the compose jobs start the stack on amd64 and on arm64", () => {
  assert.match(jobBody(ciWorkflow, "platform-compose"), /runs-on: ubuntu-latest\n/);
  assert.match(jobBody(ciWorkflow, "platform-quick-start"), /runs-on: ubuntu-24\.04-arm\n/);
});

// The checks of the running stack, each in the job that runs it: a split must not lose one.
test("the compose jobs keep each check of the running stack", () => {
  const steps = {
    "platform-compose": ["Health, console and migrated schema", "Scan the image"],
    "platform-quick-start": [
      "Console and onboarding",
      "Demo data",
      "Jobs ran only in the worker",
      "RQL parser starts on half a CPU",
    ],
  };
  for (const [job, names] of Object.entries(steps)) {
    for (const name of names) assert.ok(jobBody(ciWorkflow, job).includes(`- name: ${name}`), `${job}: ${name}`);
  }
});

// An operator builds with the defaults, type check included (heap limit, files missing from the build
// context): one job must do the same. The argument is in no compose file, so only CI passes it.
test("platform-image type-checks as an operator's build does, and only the compose jobs skip that", () => {
  const image = jobBody(ciWorkflow, "platform-image");
  assert.match(image, /run: docker build --file web\/Dockerfile --target build-oss /);
  assert.doesNotMatch(image, /--build-arg|SKIP_TYPECHECK/);
  for (const job of COMPOSE_JOBS) {
    assert.match(jobBody(ciWorkflow, job), /docker compose build --build-arg SKIP_TYPECHECK=1 web worker\n/, job);
  }
  for (const file of composeFiles) assert.doesNotMatch(file, /SKIP_TYPECHECK/);
});

// The steps of the platform jobs, each in the job that runs it: a split must not lose one.
test("each platform check runs in a job that the platform filter starts", () => {
  const checks = {
    "platform-build": ["pnpm --filter @ratel/platform... build"],
    "platform-typecheck": [
      "pnpm --filter @ratel/platform exec next typegen",
      "pnpm --filter @ratel/platform typecheck",
      "pnpm --filter @ratel/mcp-apps typecheck",
    ],
    "platform-checks": [
      "pnpm --filter @ratel/platform lint",
      "pnpm --filter @ratel/mcp-apps lint",
      "pnpm --filter @ratel/ee lint",
      "pnpm check:boundary && pnpm check:layers",
      "pnpm --filter @ratel/platform db:check",
      "pnpm --filter @ratel/ee test",
      "pnpm --filter @ratel/mcp-apps test",
      ...scriptsForOwner("platform"),
      "shellcheck -s sh install.sh scripts/reset-password.sh scripts/demo-link.sh",
    ],
  };
  for (const [job, commands] of Object.entries(checks)) {
    const body = jobBody(ciWorkflow, job);
    assert.ok(body.includes(startsOn("platform", job)), job);
    assert.match(body, /^ {4}timeout-minutes: \d+$/m, job);
    for (const command of commands) {
      assert.ok(body.split("\n").some((line) => line.trim().replace(/^run: /, "") === command), `${job}: ${command}`);
    }
  }
});

// Both legs run the same command, and Node gives each test file to one of them.
test("kafka-ingest and clickhouse run both halves of their test files", () => {
  for (const job of ["kafka-ingest", "clickhouse"]) {
    const body = jobBody(ciWorkflow, job);
    assert.match(body, /shard: \[1, 2\]\n/, job);
    const runs = body.match(/--test --test-force-exit\n/g);
    assert.equal(body.match(/--test-shard=\$\{\{ matrix\.shard \}\}\/2\n/g)?.length, runs.length, job);
  }
});

// The console needs a session (ADR-0027): the quick start proves the redirect, the headless
// admin and the seed on a signed-in visit, with a password that is new, masked and never echoed.
test("the quick start signs in as the headless admin", () => {
  const body = jobBody(ciWorkflow, "platform-quick-start");
  const step = body.slice(body.indexOf("name: Build and start from .env.example"), body.indexOf("name: Demo data"));
  assert.match(step, /admin_password=\$\(openssl rand -hex \d+\)/);
  assert.match(step, /echo "::add-mask::\$admin_password"/);
  assert.match(step, /s\/\^RATEL_ADMIN_PASSWORD=\.\*\/RATEL_ADMIN_PASSWORD=\$admin_password\//);
  assert.match(step, /== http:\/\/127\.0\.0\.1:3000\/login\*/);
  assert.doesNotMatch(step, /echo[^\n]*\$\{?admin_password\}?(?!")/);
  assert.doesNotMatch(step, /set -x/);
  const signIn = step.indexOf("ratel_session");
  assert.notEqual(signIn, -1, "the step signs in");
  assert.ok(signIn < step.indexOf("What does your agent do?"), "it signs in before it reads the console");
  assert.ok(step.indexOf("--cookie \"$jar\" http://127.0.0.1:3000/") > signIn);
});

test("image.yml publishes the app image and the demo image with the same tags", () => {
  const merge = jobBody(imageWorkflow, "merge");
  assert.match(merge, /\{ target: oss, image: ratelai\/ratel \}/);
  assert.match(merge, /\{ target: demo, image: ratelai\/ratel-demo \}/);
  for (const tag of [
    "type=semver,pattern={{version}},value=${{ inputs.version }}",
    "type=semver,pattern={{major}}.{{minor}},value=${{ inputs.version }}",
    "type=raw,value=${{ inputs.tag }},enable=${{ inputs.tag != '' }}",
    "type=edge,branch=main,enable=${{ inputs.version == '' && inputs.tag == '' }}",
  ]) {
    assert.ok(imageWorkflow.includes(tag), tag);
  }
});

// The arm64 Next build takes 11 to 19 minutes under QEMU and about 1.5 on a native runner.
test("image.yml builds each platform of each image on a native runner", () => {
  const build = jobBody(imageWorkflow, "build");
  assert.match(build, /\{ platform: amd64, runner: ubuntu-24\.04 \}/);
  assert.match(build, /\{ platform: arm64, runner: ubuntu-24\.04-arm \}/);
  assert.match(build, /target: \[oss, demo\]/);
  assert.match(build, /runs-on: \$\{\{ matrix\.arch\.runner \}\}/);
  assert.match(build, /platforms: linux\/\$\{\{ matrix\.arch\.platform \}\}/);
  assert.doesNotMatch(imageWorkflow, /setup-qemu-action|cache-(from|to):/);
});

// A tag must never name one platform only: the builds push by digest, and only `merge` tags.
test("image.yml tags an image only after both platforms are pushed", () => {
  assert.match(jobBody(imageWorkflow, "build"), /outputs: .*push-by-digest=true/);
  assert.match(jobBody(imageWorkflow, "merge"), /needs: \[build, release-smoke\]\n/);
  assert.match(jobBody(imageWorkflow, "merge"), /imagetools create/);
  assert.match(jobBody(imageWorkflow, "smoke"), /needs: merge\n/);
});

// The image runs as production and refuses the public default secrets. This job starts it on a
// throwaway database with the default password and no salt, so it must say so, or it never starts.
test("image.yml starts the pushed image on the default secrets by choice", () => {
  const smoke = jobBody(imageWorkflow, "smoke");
  assert.match(smoke, /POSTGRES_PASSWORD: ratel\n/);
  assert.match(smoke, /-e RATEL_INSECURE_DEFAULTS=1 /);
});

// A release whose image fails the smoke test gets no tag: merge, the only job that tags, needs it.
test("image.yml runs the release smoke test on the pushed digest before any tag", () => {
  const smoke = jobBody(imageWorkflow, "release-smoke");
  assert.match(smoke, /needs: build\n/);
  assert.match(smoke, /name: digests-oss-\$\{\{ matrix\.arch\.platform \}\}\n/);
  assert.match(smoke, /platform: amd64, runner: ubuntu-24\.04 \}/);
  assert.match(smoke, /platform: arm64, runner: ubuntu-24\.04-arm \}/);
  assert.match(smoke, /scripts\/release-smoke\.sh "docker\.io\/ratelai\/ratel@sha256:\$digest"/);
  assert.doesNotMatch(smoke, /continue-on-error|imagetools create/);
  assert.match(jobBody(imageWorkflow, "merge"), /needs: \[build, release-smoke\]\n/);
});

test("image.yml keeps labels, annotations, provenance and SBOM on each platform", () => {
  const build = jobBody(imageWorkflow, "build");
  assert.match(build, /labels: \$\{\{ steps\.meta\.outputs\.labels \}\}/);
  assert.match(build, /annotations: \$\{\{ steps\.meta\.outputs\.annotations \}\}/);
  assert.match(build, /provenance: mode=max\n/);
  assert.match(build, /sbom: true\n/);
});

// release-please.yml calls image.yml on the same push event, so only `inputs` tells that build apart.
test("a release merge cancels the older edge build, and nothing else does", () => {
  const push = { event_name: "push", ref: "refs/heads/main", run_id: 1 };
  const release = { ...push, event: { head_commit: { message: "chore(main): release 0.5.0 (#460)\n\nbody" } } };
  const feature = { ...push, event: { head_commit: { message: "feat: undo chore(main): release 0.5.0 (#461)" } } };
  const tag = { ...release, ref: "refs/tags/v0.5.0" };
  const dispatch = { ...push, event_name: "workflow_dispatch", event: {} };
  for (const [name, github, inputs, expected] of [
    ["release merge", release, {}, { group: "image-refs/heads/main", cancel: true }],
    ["ordinary push", feature, {}, { group: "image-refs/heads/main", cancel: false }],
    ["release build", release, { version: "0.5.0" }, { group: "image-0.5.0", cancel: false }],
    ["tag push", tag, {}, { group: "image-refs/tags/v0.5.0", cancel: false }],
    ["dispatch", dispatch, { tag: "0.0.0-test" }, { group: "image-0.0.0-test", cancel: false }],
  ]) {
    assert.deepEqual(concurrency("image.yml", github, inputs), expected, name);
  }
});

test("no workflow cancels release-please", () => {
  const github = { event_name: "push", ref: "refs/heads/main", event: { head_commit: { message: "chore(main): release 0.5.0" } } };
  assert.deepEqual(concurrency("release-please.yml", github, {}), { group: "release-please", cancel: false });
});
// The merge step is the one place where the tags are made: run it against a stub `docker`.
for (const [name, digests, ok] of [
  ["merges both platforms under every tag", ["a", "b"], true],
  ["refuses to tag one platform only", ["a"], false],
]) {
  test(`image.yml ${name}`, () => {
    const dir = mkdtempSync(join(tmpdir(), "merge-"));
    const hex = digests.map((d) => d.repeat(64));
    for (const d of hex) writeFileSync(join(dir, d), "");
    const script = runBlock(jobBody(imageWorkflow, "merge"), "Create the manifest list");
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", `docker() { echo "docker $*"; }\n${script}`], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: process.env.PATH, IMAGE: "docker.io/o/i", TAGS: "docker.io/o/i:1.2.3\ndocker.io/o/i:latest\n" },
    });
    rmSync(dir, { recursive: true });
    assert.equal(result.status === 0, ok, result.stderr);
    if (!ok) return assert.doesNotMatch(result.stdout, /create/);
    assert.equal(
      result.stdout.trim().split("\n")[0],
      `docker buildx imagetools create -t docker.io/o/i:1.2.3 -t docker.io/o/i:latest ${hex.map((d) => `docker.io/o/i@sha256:${d}`).join(" ")}`,
    );
  });
}

// The published images skip Next's type check, so platform-typecheck must check the same files. The
// route types (a wrong page or route export) are in files that `next typegen` writes: without them
// tsc passes and checks no route.
test("image.yml skips the type check that platform-typecheck does", () => {
  assert.match(jobBody(imageWorkflow, "build"), /build-args: \|\n(?: {12}.*\n)*? {12}SKIP_TYPECHECK=1\n/);
  const typecheck = jobBody(ciWorkflow, "platform-typecheck");
  const typegen = typecheck.indexOf("pnpm --filter @ratel/platform exec next typegen\n");
  assert.notEqual(typegen, -1, "platform-typecheck must write the route types");
  assert.ok(typegen < typecheck.indexOf("pnpm --filter @ratel/platform typecheck\n"), "route types before tsc");
  assert.doesNotMatch(typecheck, /SKIP_TYPECHECK/);
  assert.doesNotMatch(ciWorkflow, /RATEL_PERF_BUILD/);
});

test("web/Dockerfile checks types by default, in both editions", () => {
  for (const stage of ["build-oss", "build-cloud"]) {
    const body = dockerfile.split(/^FROM /m).find((part) => part.startsWith(`source AS ${stage}\n`));
    assert.match(body, /^ARG SKIP_TYPECHECK=\n[\s\S]*@ratel\/platform build\n/m, stage);
  }
});

// Node reads the limit from the server's own command: a deployment that sets NODE_OPTIONS keeps it.
test("the server of both images waits 2 s for each address of an outbound connection", () => {
  for (const stage of ["oss", "cloud"]) {
    const body = dockerfile.split(/^FROM /m).find((part) => part.startsWith(`runtime AS ${stage}\n`));
    const [node, ...args] = JSON.parse(body.match(/^CMD (\[.*\])$/m)[1]);
    assert.equal(node, "node", stage);
    assert.equal(args.pop(), "web/server.js", stage);
    const limit = spawnSync(
      process.execPath,
      [...args, "--print", "net.getDefaultAutoSelectFamilyAttemptTimeout()"],
      { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=1536" } },
    );
    assert.equal(limit.stdout.trim(), "2000", `${stage}: ${limit.stderr}`);
  }
});

// The runner is deleted after the job, and `imagetools create` needs no builder.
test("image.yml spends no time on a builder that it does not need", () => {
  assert.match(jobBody(imageWorkflow, "build"), /setup-buildx-action@v3\n {8}with:\n(?: {10}.*\n)*? {10}cleanup: false\n/);
  assert.doesNotMatch(jobBody(imageWorkflow, "merge"), /setup-buildx-action/);
});

// Next accepts only letters, digits, - and _ in a deployment id: `0.3.0` fails the build.
test("image.yml makes a valid Next deployment id from any image version", () => {
  assert.match(imageWorkflow, /build-args: \|\n(?: {12}.*\n)*? {12}NEXT_DEPLOYMENT_ID=\$\{\{ steps\.deployment\.outputs\.id \}\}\n/);
  const script = imageWorkflow.match(/- id: deployment\n(?: {8}.*\n)*? {8}run: (.*)\n/);
  assert.ok(script, "image.yml must have a deployment step");
  for (const [version, id] of [["0.3.1", "0-3-1"], ["1.0.0-rc.1", "1-0-0-rc-1"], ["edge", "edge"]]) {
    const result = spawnSync("bash", ["-c", script[1].replace('>> "$GITHUB_OUTPUT"', "")], {
      encoding: "utf8",
      env: { ...process.env, VERSION: version },
    });
    assert.equal(result.stdout.trim(), `id=${id}`);
  }
});

// ci-gate is the only required check, so a job missing from its `needs` cannot block a merge.
test("ci-gate needs every other job", () => {
  const jobs = [...ciWorkflow.matchAll(/^ {2}([a-z][a-z0-9-]*):\s*$/gm)]
    .map((m) => m[1])
    .filter((job) => jobBody(ciWorkflow, job).includes("\n    runs-on:") && job !== "ci-gate");
  const needs = jobBody(ciWorkflow, "ci-gate").match(/needs: \[([^\]]*)\]/);
  assert.ok(needs, "ci-gate must list its needs");
  const listed = needs[1].split(",").map((s) => s.trim());
  assert.deepEqual([...listed].sort(), [...jobs].sort());
  const summary = jobBody(ciWorkflow, "ci-gate").match(/run: \|\n {10}echo "(.*)"\n/)[1];
  assert.equal(summary, listed.map((job) => `${job}=\${{ needs.${job}.result }}`).join(" "));
});

// A required check that does not run can count as a pass: only a superseded push may drop the gate.
// A leg that an earlier run passed is skipped, and a skipped job is not a failure.
test("ci-gate fails on a failed or a cancelled job only, and names the legs that a marker skipped", () => {
  const body = jobBody(ciWorkflow, "ci-gate");
  const fail = body.match(/- name: Fail if any required job failed or was cancelled\n {8}if: >-\n((?: {10}.*\n)+)/);
  assert.ok(fail, "ci-gate must have its failing step");
  const fails = new Function("needs", "contains", `return Boolean(${fail[1].replace(/needs\.\*\.result/g, "needs")});`);
  const contains = (list, item) => list.includes(item);
  assert.equal(fails(["success", "skipped", "skipped"], contains), false);
  assert.equal(fails(["success", "skipped", "failure"], contains), true);
  assert.equal(fails(["success", "skipped", "cancelled"], contains), true);
  assert.match(body, /PASSED: \$\{\{ needs\.passed-legs\.outputs\.passed \|\| '\[\]' \}\}\n/);
});

test("ci-gate runs except on a cancelled push and a draft pull request", () => {
  const condition = jobBody(ciWorkflow, "ci-gate").match(/\n {4}if: >-\n((?: {6}.*\n)+)/);
  assert.ok(condition, "ci-gate must have a condition");
  // Without a status function, GitHub adds success() and a failed need skips the gate.
  assert.match(condition[1], /^\s*always\(\) &&/);
  const runs = new Function("github", "always", "cancelled", `return Boolean(${condition[1]});`);
  for (const [event, draft, cancelled, expected] of [
    ["push", false, false, true],
    ["push", false, true, false],
    ["pull_request", false, false, true],
    ["pull_request", false, true, true],
    ["pull_request", true, false, false],
    ["pull_request", true, true, false],
    ["workflow_dispatch", false, false, true],
    ["workflow_dispatch", false, true, true],
  ]) {
    const github = {
      event_name: event,
      event: event === "pull_request" ? { pull_request: { draft } } : {},
    };
    assert.equal(
      runs(github, () => true, () => cancelled),
      expected,
      `${event} draft=${draft} cancelled=${cancelled}`,
    );
  }
});

// The SDKs and their release workflows moved to ratel-ai/ratel-sdk.
test("ci.yml builds no SDK artifact", () => {
  assert.doesNotMatch(ciWorkflow, /dtolnay\/rust-toolchain|cargo |maturin|src\/sdk|e2e\//);
});

test("pr-title accepts conventional titles", () => {
  for (const title of [
    "feat: add evals",
    "feat(RP-178): check PR titles",
    "fix(api)!: drop v0",
    "perf: cache tokens",
    "refactor!: move web",
    "docs(adr): cut 33 ADRs",
    "test: cover reaper",
    "build: pin node",
    "ci: check titles",
    'revert: "feat: add evals"',
    "chore(deps): bump the npm-minor-patch group across 1 directory with 42 updates",
    "chore(ci): bump actions/checkout from 4 to 7",
    "chore(main): release 0.1.0",
    "chore(deps): update pkg requirement from <1.42,>=1.41.0 to >=1.41.0,<1.46 in /src",
    "fix: $(exit 1) `exit 1` '; exit 1",
  ]) {
    assert.equal(prTitleStatus(title), 0, title);
  }
});

test("pr-title rejects other titles", () => {
  for (const title of [
    "",
    "RP-169 Core flags by semantic key",
    "RP-178: feat: check PR titles",
    "Feat: add evals",
    "feature: add evals",
    "feat add evals",
    "feat:add evals",
    "feat:  ",
    "feat(): add evals",
    "feat(api: add evals",
    "Merge pull request #13 from ratel-ai/branch",
    'Revert "feat: add evals"',
    "$(exit 0)",
  ]) {
    assert.equal(prTitleStatus(title), 1, title);
  }
});

test("pr-title runs no pull-request code and needs no permission", () => {
  assert.match(prTitleWorkflow, /^permissions: \{\}$/m);
  assert.doesNotMatch(prTitleWorkflow, /pull_request_target|uses:/);
  assert.doesNotMatch(prTitleScript(), /\$\{\{/);
  assert.match(prTitleWorkflow, /types: \[opened, edited, synchronize, reopened, ready_for_review\]/);
  assert.match(jobBody(prTitleWorkflow, "pr-title"), /name: pr-title\n/);
});

// Each commit that matches costs money, and the version before comes from the push to main: with other
// paths there, a pull request would compare with an old version.
test("evals starts for the same existing files on a pull request and on main", () => {
  const lists = [...evalsWorkflow.matchAll(/^ {4}paths:\n((?: {6}- .*\n)+)/gm)].map((m) =>
    m[1].split("\n").filter(Boolean).map((line) => line.replace(/^ {6}- /, "")),
  );
  assert.equal(lists.length, 2);
  assert.deepEqual(lists[0], lists[1]);
  for (const file of lists[0]) {
    assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), `${file} does not exist`);
  }
  assert.ok(lists[0].includes("web/src/lib/agents/config.ts"));
});

// Pull request code must not reach the key: the image is built in a step before, the CLI is installed
// outside the checkout, and the log of a public repository gets no id.
test("evals gives the key to one step, which runs only the pinned CLI on the built image", () => {
  const job = jobBody(evalsWorkflow, "project-agent").replace(/^ *#.*\n/gm, "");
  assert.match(evalsWorkflow, /\npermissions:\n {2}contents: read\n\n/);
  assert.doesNotMatch(evalsWorkflow, /pull_request_target|: write/);
  assert.equal(evalsWorkflow.match(/secrets\./g).length, 1);
  const steps = job.split(/\n {6}- /).slice(1);
  assert.match(steps.at(-1), /secrets\.RATEL_API_KEY/);
  // Without it, a pull request that commits `HEAD`, `config` and `objects/` in the folder of the suite makes
  // git read its `config` there, and `core.fsmonitor` runs a command with the key.
  assert.match(steps.at(-1), /GIT_CONFIG_KEY_0: safe\.bareRepository\n {10}GIT_CONFIG_VALUE_0: explicit\n/);
  assert.match(steps.at(-1), /GIT_CONFIG_COUNT: 1\n/);
  assert.match(steps.at(-1), /--image "\$IMAGE"/);
  assert.match(job, /@ratel-ai\/cli@\d+\.\d+\.\d+\n/);
  assert.match(job, /persist-credentials: false/);
  assert.doesNotMatch(job, /pnpm|npx|npm run|\$GITHUB_WORKSPACE/);
  for (const [, script] of job.matchAll(/run: \|\n((?: {10}.*\n|\n)+)/g)) assert.doesNotMatch(script, /\$\{\{/);
});

test("evals builds the image of the suite's own build script", () => {
  const script = JSON.parse(readFileSync(new URL("../web/package.json", import.meta.url), "utf8")).scripts[
    "sandbox:project-agent:build"
  ];
  const args = (text) => [...text.matchAll(/--(?:target|build-arg) \S+/g)].map((m) => m[0]);
  const build = args(runBlock(jobBody(evalsWorkflow, "project-agent"), "Build the image"));
  assert.ok(build.length > 0);
  assert.deepEqual(build, args(script));
});

test("evals runs on a ready pull request of this repository only, within the wait of the check", () => {
  const job = jobBody(evalsWorkflow, "project-agent");
  const condition = job.match(/\n {4}if: >-\n((?: {6}.*\n)+)/)[1];
  const runs = (event_name, pull_request) =>
    new Function("github", `return ${condition}`)({ event_name, repository: "o/r", event: { pull_request } });
  const pr = (over) => ({ draft: false, head: { repo: { full_name: "o/r" } }, user: { login: "ann" }, ...over });
  assert.equal(runs("pull_request", pr({})), true);
  assert.equal(runs("pull_request", pr({ draft: true })), false);
  assert.equal(runs("pull_request", pr({ head: { repo: { full_name: "fork/r" } } })), false);
  assert.equal(runs("pull_request", pr({ user: { login: "dependabot[bot]" } })), false);
  assert.equal(runs("push"), true);
  assert.equal(runs("workflow_dispatch"), true);
  assert.ok(Number(job.match(/timeout-minutes: (\d+)/)[1]) < 30);
});

test("a new commit cancels the older evals of its pull request, and nothing else cancels a run", () => {
  const pr = (number, draft = false) =>
    concurrency("evals.yml", { event_name: "pull_request", event: { pull_request: { number, draft } } }, {});
  assert.equal(pr(7).group, "evals-pull_request-7");
  assert.equal(pr(7).cancel, true);
  // The run of a draft does nothing: one that starts late must not cancel the run of the ready event.
  assert.notEqual(pr(7, true).group, pr(7).group);
  const main = concurrency("evals.yml", { event_name: "push", ref: "refs/heads/main", event: {} }, {});
  assert.equal(main.cancel, false);
  // GitHub keeps one waiting run of a group: a run by hand must not replace the push of a commit.
  const byHand = concurrency("evals.yml", { event_name: "workflow_dispatch", ref: "refs/heads/main", event: {} }, {});
  assert.notEqual(byHand.group, main.group);
});

// Evaluates the workflow-level concurrency. The expressions it accepts are also valid JavaScript,
// once a missing property reads as empty.
function concurrency(file, github, inputs) {
  const workflow = readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
  const block = workflow.match(/^concurrency:\n((?: {2}.*\n)+)/m);
  assert.ok(block, `${file} must set concurrency`);
  const startsWith = (text, prefix) => (text ?? "").toLowerCase().startsWith(prefix.toLowerCase());
  const evaluate = (expression) =>
    new Function("github", "inputs", "startsWith", `return ${expression.replace(/(\w)\.(?=[a-z])/g, "$1?.")}`)(
      github,
      inputs,
      startsWith,
    );
  const value = (key) => {
    const raw = block[1].match(new RegExp(`^ {2}${key}: (.*)`, "m"));
    assert.ok(raw, `${file} must set ${key}`);
    assert.ok(raw[1].startsWith('"') || !raw[1].includes(": "), `${key}: YAML rejects ": " in a plain value`);
    return raw[1].replace(/^"|"$/g, "").replace(/\$\{\{(.*?)\}\}/g, (_, expression) => String(evaluate(expression.trim())));
  };
  return { group: value("group"), cancel: value("cancel-in-progress") === "true" };
}

function prTitleStatus(title) {
  const { status } = spawnSync("bash", ["-eo", "pipefail", "-c", prTitleScript()], {
    env: { PATH: process.env.PATH, PR_TITLE: title },
  });
  return status;
}

function prTitleScript() {
  const run = prTitleWorkflow.match(/^ +run: \|\n((?: {10}.*\n|\n)+)/m);
  assert.ok(run, "pr-title must have one run script");
  return run[1].replace(/^ {10}/gm, "");
}

function runBlock(job, step) {
  const block = job.match(new RegExp(`- name: ${step}\\n(?:(?! {6}- ).*\\n)*? {8}run: \\|\\n((?: {10}.*\\n|\\n)+)`));
  assert.ok(block, `missing step: ${step}`);
  return block[1].replace(/^ {10}/gm, "");
}

// The condition of a leg: its path filter on a pull request, and no marker of an earlier run
// (scripts/passed-legs.mjs).
function startsOn(output, job) {
  const filter = `(needs.changes.outputs.${output} == 'true' || github.event_name != 'pull_request')`;
  const marker = `!contains(fromJSON(needs.passed-legs.outputs.passed || '[]'), '${job}')`;
  return `\n    if: \${{ ${filter} && ${marker} }}\n`;
}

function jobBody(workflow, job) {
  const start = workflow.indexOf(`\n  ${job}:`);
  assert.notEqual(start, -1, `missing ${job} job`);

  const rest = workflow.slice(start + 1);
  const nextJob = rest.slice(1).search(/^  [a-z][a-z0-9-]*:\s*$/m);
  return nextJob === -1 ? rest : rest.slice(0, nextJob + 1);
}
