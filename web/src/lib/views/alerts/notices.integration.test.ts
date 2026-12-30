import assert from "node:assert/strict";
import { test } from "node:test";
import { createEvalsDb, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { EXPIRE_MS, MAX_ATTEMPTS } from "./deliver";
import type { SealedDestination } from "./destinations";
import { addNotice, deliverNotices, type NoticeDeps } from "./notices";
import { alertNotices } from "./schema";

const NOTICE = {
  projectId: PROJECT_ID,
  key: "harness-decision:1",
  title: "Quality fell",
  text: "Refund answers <fell>.",
  path: "/project/p/improvement/harness",
};
const destination = (id: string) => ({ id, name: `#${id}`, kind: "webhook" }) as SealedDestination;

async function setup() {
  const { db } = await createEvalsDb();
  const posted: Array<[string, string]> = [];
  const broken = new Set<string>();
  let now = new Date();
  const deps: NoticeDeps = {
    destinations: async () => [destination("a"), destination("b")],
    post: async ({ id }, { text }) => {
      if (broken.has(id)) return { ok: false, error: "refused" };
      posted.push([id, text]);
      return { ok: true };
    },
    baseUrl: () => "https://ratel.example",
    now: () => now,
  };
  return {
    db,
    posted,
    broken,
    deliver: () => deliverNotices(deps, db),
    later: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    row: async () => (await db.select().from(alertNotices))[0],
  };
}

test("a notice goes once to each destination of the project, with its link", async () => {
  const t = await setup();
  await addNotice(NOTICE, t.db);
  await addNotice({ ...NOTICE, text: "again" }, t.db);
  assert.equal(await t.deliver(), 1);
  assert.equal(await t.deliver(), 0);
  assert.deepEqual(
    t.posted.map(([id]) => id),
    ["a", "b"],
  );
  assert.equal(
    t.posted[0]?.[1],
    "*Quality fell* (Agent)\nRefund answers &lt;fell&gt;.\n<https://ratel.example/project/p/improvement/harness|Open it in Ratel>",
  );
});

test("a destination that refuses is tried again, and the other one gets no second message", async () => {
  const t = await setup();
  t.broken.add("b");
  await addNotice(NOTICE, t.db);
  for (let n = 0; n < MAX_ATTEMPTS; n++) assert.equal(await t.deliver(), 0);
  const row = await t.row();
  assert.deepEqual([row.delivery, row.attempts, row.sentTo], ["failed", MAX_ATTEMPTS, ["a"]]);
  assert.equal(t.posted.length, 1);

  const late = await setup();
  await addNotice(NOTICE, late.db);
  late.later(EXPIRE_MS + 60_000);
  await late.deliver();
  assert.deepEqual([(await late.row()).delivery, late.posted.length], ["failed", 0]);
});
