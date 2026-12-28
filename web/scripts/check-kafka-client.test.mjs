import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./check-kafka-client.mjs", import.meta.url));
const WEB = fileURLToPath(new URL("..", import.meta.url));
const PACKAGE = "@confluentinc/kafka-javascript";

/** Run with a plain environment: a test runner's loader (tsx) resolves packages on its own. */
function check(folder) {
  return spawnSync(process.execPath, [SCRIPT, folder], {
    encoding: "utf8",
    timeout: 60_000,
    env: { PATH: process.env.PATH ?? "" },
  });
}

/** The installed package's folder, and the folder of a package it depends on. */
const installed = realpathSync(
  dirname(createRequire(join(WEB, "package.json")).resolve(`${PACKAGE}/package.json`)),
);
const dependency = (name) =>
  realpathSync(
    dirname(createRequire(join(installed, "package.json")).resolve(`${name}/package.json`)),
  );

/**
 * A standalone-like folder with no node_modules above it: the package (with or without its
 * `build/`) in node_modules, and Turbopack's hashed copy of it in `web/.next/node_modules`.
 */
function standalone({ binary }) {
  const root = mkdtempSync(join(tmpdir(), "kafka-client-"));
  const copy = join(root, "node_modules", PACKAGE);
  cpSync(installed, copy, {
    recursive: true,
    filter: (source) => binary || !source.startsWith(join(installed, "build")),
  });
  for (const name of ["bindings", "file-uri-to-path"]) {
    cpSync(dependency(name), join(root, "node_modules", name), { recursive: true });
  }
  const server = join(root, "web");
  mkdirSync(join(server, ".next", "node_modules", "@confluentinc"), { recursive: true });
  symlinkSync(
    copy,
    join(server, ".next", "node_modules", "@confluentinc", "kafka-javascript-0a1b2c3d"),
  );
  return { root, server };
}

test("the installed client loads its librdkafka addon", () => {
  const run = check(WEB);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^kafka client ok: librdkafka \d+\.\d+\.\d+$/m);
});

test("a standalone copy loads the client through the server's hashed copy", () => {
  const { root, server } = standalone({ binary: true });
  try {
    const run = check(server);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^kafka client ok/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a standalone copy without the addon fails, with the reason", () => {
  const { root, server } = standalone({ binary: false });
  try {
    const run = check(server);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /does not load: Could not locate the bindings file/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a folder without the client fails, with the reason", () => {
  const empty = mkdtempSync(join(tmpdir(), "kafka-client-"));
  try {
    const run = check(empty);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /@confluentinc\/kafka-javascript is not installed/);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
