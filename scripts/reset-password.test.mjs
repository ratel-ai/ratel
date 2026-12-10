import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL("./reset-password.sh", import.meta.url));

/**
 * Runs the script with a fake `docker` first on PATH: `exec web node -` runs this machine's
 * node, and `exec db psql` records its arguments and its SQL, then answers `changed` rows.
 */
const reset = async (args, { changed = "1", web = "ok" } = {}) => {
  const bin = mkdtempSync(join(tmpdir(), "ratel-reset-"));
  const record = join(bin, "psql.txt");
  writeFileSync(
    join(bin, "docker"),
    `#!/bin/sh
case " $* " in
  *" web node "*) [ "${web}" = ok ] || exit 1; exec node - ;;
  *" db psql "*) { printf '%s\\n' "$@"; cat; } >"${record}"; echo "${changed}" ;;
  *) exit 64 ;;
esac
`,
  );
  chmodSync(join(bin, "docker"), 0o755);
  const env = { PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}` };
  const psql = () => readFileSync(record, "utf8");
  try {
    const { stdout } = await run("sh", [SCRIPT, ...args], { env });
    return { code: 0, stdout, stderr: "", psql };
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return { code: error.code, stdout: error.stdout, stderr: error.stderr, psql };
  }
};

test("gives the account a new password and prints it once", async () => {
  const { code, stdout, psql } = await reset(["Ada@Example.com"]);
  assert.equal(code, 0);
  const [, password] = /^New password for Ada@Example\.com: (\S{24})$/m.exec(stdout) ?? [];
  assert.ok(password, stdout);
  const sent = psql();
  assert.match(sent, /^email=Ada@Example\.com$/m);
  assert.match(sent, /^hash=scrypt\$32768\$8\$1\$[\w-]+\$[\w-]+$/m);
  assert.match(sent, /update local_accounts set password_hash = :'hash'/);
  assert.match(sent, /delete from local_sessions/);
  assert.ok(!sent.includes(password), "the password itself never reaches the database");
});

test("passes the email as a psql variable, never inside the statement", async () => {
  const email = "x'; drop table local_accounts; --";
  const { psql } = await reset([email], { changed: "0" });
  const sent = psql();
  assert.ok(sent.includes(`email=${email}\n`));
  assert.equal(sent.split("drop table").length, 2, "only in the variable");
});

test("an unknown email changes nothing and prints no password", async () => {
  const { code, stdout, stderr } = await reset(["nobody@example.com"], { changed: "0" });
  assert.equal(code, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /no account has the email nobody@example\.com/);
});

test("stops with a hint when the web container does not answer", async () => {
  const { code, stdout, stderr } = await reset(["ada@example.com"], { web: "down" });
  assert.equal(code, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /could not reach the web container/);
});

test("needs exactly one email", async () => {
  for (const args of [[], ["a@b.c", "d@e.f"], [""]]) {
    const { code, stderr } = await reset(args);
    assert.equal(code, 1);
    assert.match(stderr, /usage: sh scripts\/reset-password\.sh <email>/);
  }
});
