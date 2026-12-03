import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  AccountResponse,
  RatelCloudCall,
  RatelCloudClient,
} from "@/lib/contracts/cloud-remote";
import { ACCOUNT_TIMEOUT_MS, readRatelCloudAccount } from "./account";
import { RatelCloudError, RatelCloudUnavailable } from "./client";

const ACCOUNT: AccountResponse = {
  organization: { name: "Acme" },
  services: { vms: true, builds: true, simulate: true },
  quotas: [],
};

/** A client whose `getAccount` gives the next of `answers`, and records each call. */
function fakeClient(answers: Array<AccountResponse | Error | Promise<AccountResponse>>) {
  const calls: Array<RatelCloudCall<"getAccount"> | undefined> = [];
  const client = {
    async call(name: string, request?: RatelCloudCall<"getAccount">) {
      assert.equal(name, "getAccount");
      calls.push(request);
      const answer = answers.shift();
      if (!answer) throw new Error("no answer left");
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as RatelCloudClient;
  return { client, calls };
}

test("the account read has a short deadline", async () => {
  const { client, calls } = fakeClient([ACCOUNT]);
  const read = await readRatelCloudAccount(client);
  assert.deepEqual(read, { ok: true, account: ACCOUNT });
  assert.equal(ACCOUNT_TIMEOUT_MS, 5_000);
  assert.equal(calls[0]?.timeoutMs, 5_000);
});

test("a failed read is kept for 15 seconds: no call goes to Cloud in that time", async () => {
  let now = 1_000_000;
  const down = new RatelCloudUnavailable("down", { transient: true });
  const { client, calls } = fakeClient([down, ACCOUNT]);
  const first = await readRatelCloudAccount(client, { now: () => now });
  assert.equal(first.ok, false);
  now += 14_999;
  const kept = await readRatelCloudAccount(client, { now: () => now });
  assert.equal(kept.ok, false);
  assert.ok(!kept.ok && kept.error === down);
  assert.equal(calls.length, 1);
  now += 1;
  const again = await readRatelCloudAccount(client, { now: () => now });
  assert.deepEqual(again, { ok: true, account: ACCOUNT });
  assert.equal(calls.length, 2);
});

test("a refused key is a failed read too, kept the same way", async () => {
  let now = 0;
  const refused = new RatelCloudError("unauthorized", 401, "no");
  const { client, calls } = fakeClient([refused]);
  await readRatelCloudAccount(client, { now: () => now });
  now += 10_000;
  const kept = await readRatelCloudAccount(client, { now: () => now });
  assert.ok(!kept.ok && kept.error === refused);
  assert.equal(calls.length, 1);
});

test("an answer is kept for ttlMs; with ttlMs 0 each read calls Cloud", async () => {
  let now = 0;
  const { client, calls } = fakeClient([ACCOUNT, ACCOUNT, ACCOUNT]);
  await readRatelCloudAccount(client, { now: () => now, ttlMs: 60_000 });
  now += 59_999;
  await readRatelCloudAccount(client, { now: () => now, ttlMs: 60_000 });
  assert.equal(calls.length, 1);
  await readRatelCloudAccount(client, { now: () => now, ttlMs: 0 });
  assert.equal(calls.length, 2);
});

test("reads at the same time share one call", async () => {
  let release: (account: AccountResponse) => void = () => undefined;
  const pending = new Promise<AccountResponse>((resolve) => {
    release = resolve;
  });
  const { client, calls } = fakeClient([pending]);
  const both = Promise.all([readRatelCloudAccount(client), readRatelCloudAccount(client)]);
  release(ACCOUNT);
  const [a, b] = await both;
  assert.deepEqual(a, { ok: true, account: ACCOUNT });
  assert.deepEqual(b, a);
  assert.equal(calls.length, 1);
});
