import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool, PoolConfig } from "pg";
import { resolveConfig } from "@/config";
import {
  createRqlPool,
  RQL_CONNECT_WAIT_MS,
  RQL_POOL_MAX,
  rqlDatabaseUrl,
  rqlLoginMessage,
} from "@/lib/platform/db/rql-pool";

test("RQL_DATABASE_URL wins over DATABASE_URL", () => {
  const config = resolveConfig({
    env: { DATABASE_URL: "postgres://primary/ratel", RQL_DATABASE_URL: "postgres://replica/ratel" },
  });
  assert.equal(rqlDatabaseUrl(config), "postgres://replica/ratel");
});

test("without RQL_DATABASE_URL, RQL uses DATABASE_URL", () => {
  const config = resolveConfig({ env: { DATABASE_URL: "postgres://primary/ratel" } });
  assert.equal(rqlDatabaseUrl(config), "postgres://primary/ratel");
});

test("createRqlPool opens a small pool of its own on the RQL url", () => {
  const made: PoolConfig[] = [];
  const config = resolveConfig({
    env: { DATABASE_URL: "postgres://primary/ratel", RQL_DATABASE_URL: "postgres://replica/ratel" },
  });
  createRqlPool(config, (poolConfig) => {
    made.push(poolConfig);
    return fakePool();
  });
  assert.equal(made.length, 1);
  assert.equal(made[0].connectionString, "postgres://replica/ratel");
  assert.equal(made[0].max, RQL_POOL_MAX);
  assert.ok(RQL_POOL_MAX < config.database.poolMax, "smaller than the primary pool");
});

test("a run waits for its connection for RQL_CONNECT_WAIT_MS at most, or less when the database says so", () => {
  const waitOf = (env: Record<string, string>) => {
    const made: PoolConfig[] = [];
    createRqlPool(
      resolveConfig({ env: { DATABASE_URL: "postgres://primary/ratel", ...env } }),
      (c) => {
        made.push(c);
        return fakePool();
      },
    );
    return made[0].connectionTimeoutMillis;
  };
  assert.equal(waitOf({}), RQL_CONNECT_WAIT_MS);
  assert.equal(waitOf({ DATABASE_CONNECT_TIMEOUT_MS: "1000" }), 1000);
});

test("the log line of each login says what keeps a query in its project", () => {
  const line = (dedicated: boolean, settingsFixed: boolean) =>
    rqlLoginMessage({ login: "u", dedicated, settingsFixed });
  assert.match(line(false, false), /compiler alone keeps a query in its project/);
  assert.match(line(false, false), /RQL_DATABASE_URL/);
  assert.match(line(true, false), /login of its own.*compiler keeps a query in its project/);
  assert.match(line(true, true), /login of its own.*cannot change its role or its project/);
  assert.match(
    line(false, true),
    /can read the base tables.*cannot change its role or its project/,
  );
});

test("createRqlPool fails with a clear message when no database is configured", () => {
  assert.throws(() => createRqlPool(resolveConfig(), fakePool), /RQL_DATABASE_URL or DATABASE_URL/);
});

function fakePool(): Pick<Pool, "on"> {
  return { on: () => ({}) } as unknown as Pick<Pool, "on">;
}
