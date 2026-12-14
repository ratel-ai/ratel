import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { cacheVersion, EXCLUDED, isExcluded, LEGS, legHashes, PREFIX, prune } from "./passed-legs.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = join(root, "scripts/passed-legs.mjs");
const read = (file) => readFileSync(join(root, file), "utf8");
const NAMES = [
  "design-system",
  "platform-build",
  "platform-typecheck",
  "platform-checks",
  "platform-test",
  "kafka-ingest",
  "clickhouse",
  "deploy",
  "platform-image",
  "platform-compose",
  "platform-quick-start",
];
// The legs that build an image: the Dockerfile decides what they read.
const IMAGE_LEGS = ["platform-image", "platform-compose", "platform-quick-start"];
const BUCKET = "example-markers";
const REGION = "eu-example-1";
const STORE = { MARKERS_BUCKET: BUCKET, MARKERS_REGION: REGION };
const RUN = "https://github.com/ratel-ai/ratel/actions/runs/1";
const HASH = "a".repeat(64);

const temporary = [];
after(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

// A checkout with one file of each kind that the rules name, and some that they do not.
const FILES = {
  ".github/workflows/ci.yml": 'env:\n  CACHE_VERSION: "1"\n',
  ".github/workflows/nightly.yml": "nightly",
  ".github/workflows/mark-passed.yml": "mark",
  ".github/dependabot.yml": "bot",
  ".claude/skills/verify/SKILL.md": "skill",
  "README.md": "readme",
  "AGENTS.md": "agents",
  "CHANGELOG.md": "changes",
  "LICENSE": "licence",
  "llms.txt": "index",
  "docs/adr/0001.md": "decision",
  "docs/schemas/query.schema.json": "{}",
  "examples/mastra/agent.ts": "agent",
  "pnpm-lock.yaml": "lock",
  "scripts/link-ee.mjs": "link",
  "web/Dockerfile": "FROM scratch",
  "web/README.md": "web",
  "web/src/format.ts": "format",
};

test("the same tree gives the same hashes, and each leg has its own", () => {
  const hashes = legHashes(repository(FILES));

  assert.deepEqual(Object.keys(hashes), NAMES);
  assert.equal(new Set(Object.values(hashes)).size, NAMES.length);
  for (const hash of Object.values(hashes)) assert.match(hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(legHashes(repository(FILES)), hashes);
});

const changes = {
  "files that no leg reads": {
    files: {
      "AGENTS.md": "x",
      "CHANGELOG.md": "x",
      "llms.txt": "x",
      "docs/adr/0001.md": "x",
      "docs/new/page.md": "x",
      "examples/mastra/agent.ts": "x",
      ".claude/skills/verify/SKILL.md": "x",
      ".github/workflows/nightly.yml": "x",
      ".github/workflows/mark-passed.yml": "x",
      ".github/dependabot.yml": "x",
    },
    legs: [],
  },
  "the README (a script test reads it)": { files: { "README.md": "x" }, legs: ["platform-checks"] },
  "the verify script (the run with the setting on reads it)": {
    files: { ".claude/skills/verify/verify.sh": "x", ".claude/skills/verify/mint-key.mts": "x" },
    legs: ["clickhouse"],
  },
  "the AWS production guide and the upload workflow (a script test reads them)": {
    files: { "docs/self-hosting/aws-production.md": "x", ".github/workflows/deploy-templates.yml": "x" },
    legs: ["platform-checks"],
  },
  "a JSON schema under docs/ (a test reads it)": {
    files: { "docs/schemas/query.schema.json": "x" },
    legs: NAMES,
  },
  "an app file": { files: { "web/src/format.ts": "x" }, legs: NAMES },
  "a markdown file of the app": { files: { "web/README.md": "x" }, legs: NAMES },
  "the lockfile": { files: { "pnpm-lock.yaml": "x" }, legs: NAMES },
  "a script": { files: { "scripts/link-ee.mjs": "x" }, legs: NAMES },
  "the Dockerfile": { files: { "web/Dockerfile": "x" }, legs: NAMES },
  "the licence": { files: { "LICENSE": "x" }, legs: NAMES },
  "a new workflow": { files: { ".github/workflows/new.yml": "x" }, legs: NAMES },
  "a new action": { files: { ".github/actions/new/action.yml": "x" }, legs: NAMES },
  "a new path at the root": { files: { "new/file": "x" }, legs: NAMES },
  "a new markdown file at the root": { files: { "NEW.md": "x" }, legs: NAMES },
  "a new kind of file under docs/": { files: { "docs/example.json": "x" }, legs: NAMES },
  "a deleted file": { files: { "web/src/format.ts": null }, legs: NAMES },
  CACHE_VERSION: {
    files: { ".github/workflows/ci.yml": 'env:\n  CACHE_VERSION: "2"\n' },
    legs: NAMES,
  },
};

for (const [name, { files, legs }] of Object.entries(changes)) {
  test(`a change of ${name} changes the hash of: ${legs.length === NAMES.length ? "each leg" : legs.join(", ") || "no leg"}`, () => {
    const dir = repository(FILES);
    const before = legHashes(dir);
    commit(dir, files);
    const now = legHashes(dir);

    assert.deepEqual(
      NAMES.filter((leg) => now[leg] !== before[leg]),
      legs,
    );
  });
}

test("the mode and the name of a file are in the hash, the commit itself is not", () => {
  const dir = repository(FILES);
  const before = legHashes(dir);
  git(dir, "commit", "--allow-empty", "-qm", "empty");
  assert.deepEqual(legHashes(dir), before);

  chmodSync(join(dir, "scripts/link-ee.mjs"), 0o755);
  git(dir, "commit", "-qam", "mode");
  const mode = legHashes(dir);
  assert.notEqual(mode.deploy, before.deploy);

  git(dir, "mv", "web/src/format.ts", "web/src/formatted.ts");
  git(dir, "commit", "-qm", "rename");
  assert.notEqual(legHashes(dir).deploy, mode.deploy);
});

test("the hash is of the commit, not of the files of the checkout", () => {
  const dir = repository(FILES);
  const before = legHashes(dir);
  writeFileSync(join(dir, "web/src/format.ts"), "not committed");
  rmSync(join(dir, "README.md"));
  assert.deepEqual(legHashes(dir), before);
});

test("the cache version is one quoted number in ci.yml", () => {
  assert.equal(cacheVersion('env:\n  A: b\n  CACHE_VERSION: "12"\n'), "12");
  const twice = '  CACHE_VERSION: "1"\n  CACHE_VERSION: "2"\n';
  for (const bad of ["", "env:\n  CACHE_VERSION: 1\n", twice])
    assert.throws(() => cacheVersion(bad), /CACHE_VERSION/);
  assert.match(cacheVersion(read(".github/workflows/ci.yml")), /^\d+$/);
});

test("prune leaves in the checkout exactly the files that the hash of the leg covers", () => {
  for (const leg of NAMES) {
    const dir = repository(FILES);
    prune(leg, dir);
    for (const file of Object.keys(FILES))
      assert.equal(existsSync(join(dir, file)), !isExcluded(leg, file), `${leg}: ${file}`);
  }
  assert.throws(() => prune("other", "."), /not a leg/);
});

test("prune as a command deletes the files, and refuses a name that is not a leg", () => {
  const dir = repository(FILES);
  const result = run(["prune", "deploy", dir]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!existsSync(join(dir, "README.md")));
  assert.ok(existsSync(join(dir, "web/README.md")));
  assert.equal(run(["prune", "other", dir]).status, 1);
});

test("each rule still names a file of this repository", () => {
  const files = git(root, "ls-files").split("\n");
  for (const rule of [...EXCLUDED, ...Object.values(LEGS).flat()])
    assert.ok(
      files.some((file) => rule.test(file)),
      String(rule),
    );
});

// The image legs delete the excluded files too. This is for the builds that do not: image.yml and
// an operator. The Dockerfile copies a list of paths, and none of them holds an excluded file.
test("no image can read a file that the hashes leave out: the Dockerfile copies none", () => {
  const copied = [...read("web/Dockerfile").matchAll(/^COPY (?!--from=)(.+)$/gm)].flatMap(
    ([, words]) => words.trim().split(/\s+/).slice(0, -1),
  );
  assert.ok(copied.includes("web") && copied.includes("pnpm-lock.yaml"), copied.join(" "));
  for (const source of copied) assert.match(source, /^[\w@./-]+$/, `a pattern in COPY: ${source}`);

  const inImage = (file) => copied.some((source) => file === source || file.startsWith(`${source}/`));
  const readable = git(root, "ls-files")
    .split("\n")
    .filter((file) => IMAGE_LEGS.some((leg) => isExcluded(leg, file)) && inImage(file));
  assert.deepEqual(readable, []);
  // A rule that can match under a copied path is refused too, before a file is there.
  for (const source of copied.filter((source) => !source.includes(".")))
    for (const leg of IMAGE_LEGS) assert.ok(!isExcluded(leg, `${source}/new/README.md`), source);
});

test("a leg passed only when the store holds its own marker", () => {
  const dir = repository(FILES);
  const hashes = legHashes(dir);
  const aws = fakeAws(`case "$*" in
    *"${PREFIX}/deploy/${hashes.deploy} "*) echo '{"Metadata":{"run":"${RUN}"}}' ;;
    *) echo "An error occurred (403) when calling the HeadObject operation: Forbidden" >&2; exit 254 ;;
  esac`);

  const result = run(["find", dir], aws, STORE);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.outputs, { hashes: JSON.stringify(hashes), passed: '["deploy"]' });
  assert.match(result.summary, /`deploy` \| skipped, passed in https:\S+\/runs\/1 /);
  assert.match(result.summary, /`platform-test` \| runs: /);
  assert.deepEqual(
    aws.calls().sort(),
    NAMES.map(
      (leg) =>
        `s3api head-object --bucket ${BUCKET} --key ${PREFIX}/${leg}/${hashes[leg]} --region ${REGION} --output json`,
    ).sort(),
  );
});

test("on any lookup error every leg runs, and the hashes are still there", () => {
  const dir = repository(FILES);
  const stores = {
    "no access": fakeAws('echo "Unable to locate the access keys" >&2; exit 253'),
    "an answer that is not JSON": fakeAws("echo not-json"),
    "no AWS CLI": null,
  };
  for (const [name, aws] of Object.entries(stores)) {
    const result = run(["find", dir], aws, STORE);
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    assert.equal(result.outputs.passed, "[]", name);
    assert.equal(Object.keys(JSON.parse(result.outputs.hashes)).length, NAMES.length, name);
  }
});

// No repository variable, or a pull request from a fork: ci.yml gives no bucket.
test("with no store every leg runs, no marker is read and no hash goes out to be marked", () => {
  const dir = repository(FILES);
  const aws = fakeAws(`echo '{"Metadata":{"run":"${RUN}"}}'`);
  for (const env of [{}, { MARKERS_BUCKET: "", MARKERS_REGION: REGION }, { MARKERS_BUCKET: BUCKET }]) {
    const result = run(["find", dir], aws, env);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.outputs, { hashes: "{}", passed: "[]" });
    assert.match(result.summary, /`deploy` \| runs: no marker store /);
  }
  assert.deepEqual(aws.calls(), []);
});

test("a checkout that cannot be hashed gives no output, so every leg runs and none is marked", () => {
  const result = run(["find", join(repository(FILES), "missing")], fakeAws("echo '{}'"), STORE);
  assert.equal(result.status, 1);
  assert.deepEqual(result.outputs, {});
});

test("mark writes one empty object that names the run, and an error does not fail the run", () => {
  const aws = fakeAws("echo '{}'");
  const ok = run(["mark", "platform-test", HASH], aws, STORE);
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(aws.calls(), [
    `s3api put-object --bucket ${BUCKET} --key ${PREFIX}/platform-test/${HASH} --metadata run=${RUN} --region ${REGION} --output json`,
  ]);

  const refused = run(["mark", "deploy", HASH], fakeAws("echo AccessDenied >&2; exit 254"), STORE);
  assert.equal(refused.status, 0);
  assert.match(refused.stdout, /^::warning::.*deploy.*AccessDenied/m);
});

test("mark refuses a leg or a hash that is not one, and writes nothing with no store", () => {
  const aws = fakeAws("echo '{}'");
  for (const args of [["other", HASH], ["deploy", ""], ["deploy", "../x"], ["deploy"]])
    assert.equal(run(["mark", ...args], aws, STORE).status, 1, args.join(" "));
  const none = run(["mark", "deploy", HASH], aws, {});
  assert.equal(none.status, 0);
  assert.match(none.stdout, /^::warning::.*no marker store/m);
  assert.deepEqual(aws.calls(), []);
});

// The contract with the workflows.
const ci = read(".github/workflows/ci.yml");
const jobs = jobBlocks(ci);
const mark = read(".github/workflows/mark-passed.yml");
const FORK =
  "(github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository)";

test("the legs of the script are the jobs of ci.yml that cost time", () => {
  // These run in each case: the path filter, the lookup, the scans and the gate.
  const always = ["changes", "passed-legs", "dependency-scan", "secret-scan", "denied-strings", "ci-gate"];
  const legs = Object.keys(jobs).filter((name) => jobs[name].includes("\n    runs-on:") && !always.includes(name));
  assert.deepEqual(legs.sort(), [...NAMES].sort());
});

test("each leg of ci.yml is skipped by its own marker only, and keeps its path filter", () => {
  for (const leg of NAMES) {
    const condition = /^ {4}if: (.*)$/m.exec(jobs[leg])[1];
    const filter = /^\$\{\{ \(needs\.changes\.outputs\.[a-z_]+ == 'true' \|\| github\.event_name != 'pull_request'\) && /;
    const own = `&& !contains(fromJSON(needs.passed-legs.outputs.passed || '[]'), '${leg}') }}`;
    assert.match(condition, filter, leg);
    assert.ok(condition.endsWith(own), leg);
    assert.equal(condition.match(/contains\(/g).length, 1, leg);
    assert.match(jobs[leg], /^ {4}needs: \[changes, passed-legs\]$/m, leg);
  }
});

test("each leg deletes what its hash leaves out, before a step reads the checkout", () => {
  for (const leg of NAMES) {
    const steps = stepsOf(jobs[leg]);
    assert.match(steps[0], /^uses: actions\/checkout@v\d+$/, leg);
    assert.equal(steps[1], `run: node scripts/passed-legs.mjs prune ${leg} .`, leg);
    assert.equal(steps.filter((step) => step.includes("actions/checkout@")).length, 1, leg);
  }
});

test("the marker of a leg needs that leg alone, the whole of it, and a hash", () => {
  const marks = Object.keys(jobs).filter((name) =>
    /^ {4}uses: .*mark-passed\.yml$/m.test(jobs[name]),
  );
  assert.deepEqual(
    marks.sort(),
    NAMES.map((leg) => `${leg}-passed`).sort(),
  );
  for (const leg of NAMES) {
    const text = jobs[`${leg}-passed`];
    const hash = `fromJSON(needs.passed-legs.outputs.hashes || '{}').${leg}`;
    assert.ok(text.startsWith(`    needs: [passed-legs, ${leg}]\n`), leg);
    assert.ok(
      text.includes(`if: \${{ needs.${leg}.result == 'success' && ${hash} != '' }}\n`),
      leg,
    );
    assert.ok(text.includes(`      leg: ${leg}\n      hash: \${{ ${hash} }}\n`), leg);
  }
  // A marker that was not written is not a failure of the run.
  assert.match(mark, /^ {4}continue-on-error: true$/m);
});

test("only the jobs that read or write markers can get the AWS role, and they run no app code", () => {
  const withToken = Object.keys(jobs).filter((name) => jobs[name].includes("id-token: write"));
  assert.deepEqual(withToken.sort(), ["passed-legs", ...NAMES.map((leg) => `${leg}-passed`)].sort());
  assert.doesNotMatch(ci.slice(0, ci.indexOf("\njobs:\n")), /id-token/);
  for (const text of [jobs["passed-legs"], mark])
    assert.doesNotMatch(text.replace(/^ *#.*$/gm, ""), /pnpm|npm |docker|node --test/);
  // mark-passed.yml asks for no permission: it has those of its caller. A request for more than a run
  // has stops the whole run before it starts.
  assert.doesNotMatch(mark, /^ *permissions:/m);
});

test("a pull request from a fork reads no marker and writes none", () => {
  const lookup = jobs["passed-legs"];
  assert.ok(lookup.includes(`      MARKERS_BUCKET: \${{ ${FORK} && vars.CI_MARKERS_BUCKET || '' }}\n`));
  // The one other place that names the bucket is the job that writes, and a fork does not start it.
  assert.equal(ci.match(/vars\.CI_MARKERS_BUCKET/g).length, 1);
  assert.ok(mark.includes(`    if: \${{ ${FORK} }}\n`));
});

test("the lookup cannot fail its job, and it follows the draft rule", () => {
  const steps = stepsOf(jobs["passed-legs"]);
  assert.equal(steps.length, 3);
  for (const step of steps) assert.match(step, /^ {8}continue-on-error: true$/m);
  assert.match(steps[1], /^ {8}if: env\.MARKERS_BUCKET != ''$/m);
  assert.ok(steps[2].includes("run: node scripts/passed-legs.mjs find .\n"));
  assert.match(
    jobs["passed-legs"],
    /^ {4}if: github\.event_name != 'pull_request' \|\| !github\.event\.pull_request\.draft$/m,
  );
});

test("the bucket, the role and the region come from repository variables: no value is in a file", () => {
  for (const text of [jobs["passed-legs"], mark]) {
    assert.ok(text.includes("role-to-assume: ${{ vars.CI_MARKERS_ROLE_ARN }}\n"));
    assert.ok(text.includes("aws-region: ${{ vars.CI_MARKERS_REGION }}\n"));
    assert.ok(text.includes("MARKERS_REGION: ${{ vars.CI_MARKERS_REGION }}\n"));
  }
  assert.ok(mark.includes("MARKERS_BUCKET: ${{ vars.CI_MARKERS_BUCKET }}\n"));
  for (const text of [ci, mark, read("scripts/passed-legs.mjs")])
    assert.doesNotMatch(text, /arn:aws|\d{12}|s3:\/\//);
});

test("the nightly run skips nothing: it reads no marker", () => {
  assert.doesNotMatch(read(".github/workflows/nightly.yml"), /passed-legs|mark-passed|CI_MARKERS/);
});

function repository(files) {
  const dir = temporaryDir();
  git(dir, "init", "-q");
  commit(dir, files);
  return dir;
}

function commit(dir, files) {
  for (const [file, text] of Object.entries(files)) {
    const target = join(dir, file);
    if (text === null) rmSync(target);
    else {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "change");
}

function git(dir, ...args) {
  const result = spawnSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

// An `aws` that logs its arguments, then runs `text`.
function fakeAws(text) {
  const dir = temporaryDir();
  const log = join(dir, "calls");
  writeFileSync(join(dir, "aws"), `#!/bin/sh\necho "$*" >> "${log}"\n${text}\n`);
  chmodSync(join(dir, "aws"), 0o755);
  return {
    dir,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
  };
}

function run(args, aws, env = {}) {
  const dir = temporaryDir();
  const [output, summary] = [join(dir, "output"), join(dir, "summary")];
  for (const file of [output, summary]) writeFileSync(file, "");
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: {
      // git is in /usr/bin; the AWS CLI is not, on a runner and on macOS.
      PATH: [...(aws ? [aws.dir] : []), "/usr/bin", "/bin"].join(":"),
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_REPOSITORY: "ratel-ai/ratel",
      GITHUB_RUN_ID: "1",
      ...env,
    },
  });
  const lines = readFileSync(output, "utf8").split("\n").filter(Boolean);
  const outputs = Object.fromEntries(
    lines.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
  return { ...result, outputs, summary: readFileSync(summary, "utf8") };
}

function temporaryDir() {
  const dir = mkdtempSync(join(tmpdir(), "passed-legs-"));
  temporary.push(dir);
  return dir;
}

// The jobs of a workflow by name, each with its text: no YAML parser here.
function jobBlocks(text) {
  const blocks = {};
  const parts = text.slice(text.indexOf("\njobs:\n")).split(/^ {2}([\w-]+):\n/m);
  for (let i = 1; i < parts.length; i += 2) blocks[parts[i]] = parts[i + 1];
  return blocks;
}

function stepsOf(job) {
  return job
    .slice(job.indexOf("\n    steps:\n"))
    .split(/\n {6}- /)
    .slice(1);
}

// web/src/config-reference.test.ts compares docs/settings.md with what config.ts generates.
test("platform-test keeps docs/settings.md in its hash, and no other leg does", () => {
  assert.equal(isExcluded("platform-test", "docs/settings.md"), false);
  assert.equal(isExcluded("platform-build", "docs/settings.md"), true);
  assert.equal(isExcluded("platform-test", "docs/self-hosting/integrations.md"), true);
});
