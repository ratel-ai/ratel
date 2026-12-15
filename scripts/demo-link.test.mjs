import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL("./demo-link.sh", import.meta.url));
const TOKEN = "a".repeat(64);

/**
 * Runs the script in a fake install directory with `.env`, and a fake `docker` first on PATH:
 * `exec db psql` records its arguments and its SQL, then answers `answer` (or fails).
 */
const link = async ({ env = "RATEL_DEMO_LAUNCH=1\n", answer = TOKEN, psql = "ok" } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "ratel-demo-link-"));
  mkdirSync(join(dir, "scripts"));
  cpSync(SCRIPT, join(dir, "scripts", "demo-link.sh"));
  writeFileSync(join(dir, ".env"), env);
  const bin = mkdtempSync(join(tmpdir(), "ratel-demo-link-bin-"));
  const record = join(bin, "psql.txt");
  writeFileSync(
    join(bin, "docker"),
    `#!/bin/sh
case " $* " in
  *" db psql "*) { printf '%s\\n' "$@"; cat; } >"${record}"; [ "${psql}" = ok ] || exit 1; echo "${answer}" ;;
  *) exit 64 ;;
esac
`,
  );
  chmodSync(join(bin, "docker"), 0o755);
  const sent = () => (existsSync(record) ? readFileSync(record, "utf8") : null);
  try {
    const { stdout, stderr } = await run("sh", [join(dir, "scripts", "demo-link.sh")], {
      env: { PATH: `${bin}:${process.env.PATH}` },
    });
    return { code: 0, stdout, stderr, sent };
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return { code: error.code, stdout: error.stdout, stderr: error.stderr, sent };
  }
};

test("prints a one-time link on the install's address, and the token is on no command line", async () => {
  const local = await link();
  assert.equal(local.code, 0);
  assert.match(local.stdout, new RegExp(`^Open the demo: http://localhost:3000/demo\\?token=${TOKEN}$`, "m"));
  assert.match(local.stdout, /works once, for 15 minutes/);
  const sent = local.sent();
  assert.match(sent, /insert into local_demo_launches \(token_hash\)/);
  assert.match(sent, /gen_random_uuid\(\)/);

  const custom = await link({ env: "RATEL_DEMO_LAUNCH=1\nRATEL_PORT=4000\n" });
  assert.match(custom.stdout, /^Open the demo: http:\/\/localhost:4000\/demo\?token=/m);
  const based = await link({ env: "RATEL_DEMO_LAUNCH=1\nBASE_URL=http://box.local:3000/\n" });
  assert.match(based.stdout, /^Open the demo: http:\/\/box\.local:3000\/demo\?token=/m);
});

test("does nothing while demo links are off", async () => {
  for (const env of ["", "RATEL_DEMO_LAUNCH=0\n", "RATEL_DEMO_LAUNCH=true\n"]) {
    const off = await link({ env });
    assert.equal(off.code, 1, env);
    assert.match(off.stderr, /demo links are off/);
    assert.equal(off.sent(), null, "never reaches the database");
  }
});

test("says why there is no link, and prints none", async () => {
  for (const [answer, words] of [
    ["refused:real-data", /projects that are not demos/],
    ["refused:setup", /no admin yet/],
    ["refused:no-demo", /demo data is not loaded/],
    ["something else", /did not make a token/],
  ]) {
    const refused = await link({ answer });
    assert.equal(refused.code, 1, answer);
    assert.match(refused.stderr, words, answer);
    assert.doesNotMatch(refused.stdout, /Open the demo/, answer);
  }
});

test("on a release without demo links, says so and prints no link", async () => {
  const old = await link({ psql: "fail" });
  assert.equal(old.code, 1);
  assert.match(old.stderr, /older than them/);
  assert.equal(old.stdout, "");
});
