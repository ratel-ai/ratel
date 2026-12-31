import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import { composition } from "@/lib/composition/ports";
import type { CoreFlag, FlagSubject } from "@/lib/contracts/feature-flags";
import { type getDb, setDbForTest } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { liveFixFaces } from "./card-visuals-wiring";

/** The faces kept between requests, where an edition decides each flag for each request. */

const PROPOSAL = "55555555-5555-4555-8555-555555555555";
const CARDS = [{ visual: [{ type: "fix", fixId: `prompt:${PROPOSAL}` }] }];

type Decide = (flag: CoreFlag, subject: FlagSubject) => boolean;
const ALL_ON: Decide = () => true;

let client: PGlite;
let restoreDb: () => void;
let project: string;
let clock: number;
const savedPort = composition.featureFlags;

/** One request's read of the faces, with the flags as the edition decides them for it. */
function request(decide: Decide) {
  composition.featureFlags = { enabled: async (flag, subject) => decide(flag, subject) };
  return liveFixFaces(project, CARDS, () => clock);
}

before(async () => {
  client = await createMigratedPGlite();
  restoreDb = setDbForTest(drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>);
  await client.exec(
    `insert into organizations (id, name, slug) values ('${LOCAL_ORGANIZATION_ID}', 'Acme', 'acme') on conflict do nothing;`,
  );
});

// A project of its own per test: the process keeps the faces of the others.
beforeEach(async () => {
  clock = 0;
  project = crypto.randomUUID();
  await client.query(
    "insert into projects (id, organization_id, name, slug) values ($1, $2, 'Agent', $3)",
    [project, LOCAL_ORGANIZATION_ID, project],
  );
  await client.query("delete from prompt_edit_proposals");
  await client.query(
    `insert into prompt_edit_proposals
       (id, project_id, target, target_key, prompt_name, base_version, base_text, candidate_text, pattern, status, created_by)
     values ($1, $2, 'code', 'code:a:support', 'support', 'abc', 'Old', 'New', 'refund failed', 'ready', 'agent')`,
    [PROPOSAL, project],
  );
});

after(async () => {
  composition.featureFlags = savedPort;
  restoreDb();
  await client.close();
});

test("a request with fixRequests on gets its faces after one with it off", async () => {
  assert.equal((await request((flag) => flag !== "fixRequests")).size, 0);
  assert.equal((await request(ALL_ON)).size, 1);
});

test("a request with fixRequests off gets no faces after one with it on", async () => {
  assert.equal((await request(ALL_ON)).size, 1);
  assert.equal((await request((flag) => flag !== "fixRequests")).size, 0);
});

// `loadFixes` asks for `fixRequests` with the organization too: an edition can answer that apart.
const OFF: [string, Decide][] = [
  [
    "fixRequests for the organization",
    (flag, { organizationId }) => flag !== "fixRequests" || !organizationId,
  ],
  ["sessionIssues", (flag) => flag !== "sessionIssues"],
  ["sessionIssueModel", (flag) => flag !== "sessionIssueModel"],
];

for (const [name, decide] of OFF) {
  test(`requests that differ in ${name} do not share faces, and each keeps its own`, async () => {
    const on = await request(ALL_ON);
    const off = await request(decide);
    assert.notEqual(off, on);
    assert.equal(await request(ALL_ON), on);
    assert.equal(await request(decide), off);
  });
}

test("requests with the same flags share one read for 60 seconds", async () => {
  const first = await request(ALL_ON);
  clock = 59_999;
  assert.equal(await request(ALL_ON), first);
  clock = 60_000;
  assert.notEqual(await request(ALL_ON), first);
});

test("a flag that cannot be read counts as off", async () => {
  const unreadable =
    (unread: CoreFlag): Decide =>
    (flag) => {
      if (flag === unread) throw new Error("flag service down");
      return true;
    };
  await request(ALL_ON);
  assert.equal((await request(unreadable("fixRequests"))).size, 0);
  for (const unread of ["sessionIssues", "sessionIssueModel"] as const) {
    const off = await request((flag) => flag !== unread);
    assert.equal(await request(unreadable(unread)), off);
  }
});

test("faces are read with the flag values they are kept under", async () => {
  // `fixRequests` changes after its first answers: the read must not ask again and keep a mix.
  const asked = new Set<string>();
  const changing = await request((flag, subject) => {
    if (flag !== "fixRequests") return true;
    const key = JSON.stringify(subject);
    if (asked.has(key)) return false;
    asked.add(key);
    return true;
  });
  assert.equal(changing.size, 1);
  assert.equal(await request(ALL_ON), changing);
});

test("an organization that cannot be read costs the faces, never the cards, and is not kept", async () => {
  const restore = setDbForTest({
    select: () => {
      throw new Error("no database");
    },
  } as unknown as ReturnType<typeof getDb>);
  try {
    assert.equal((await request(ALL_ON)).size, 0);
  } finally {
    restore();
  }
  assert.equal((await request(ALL_ON)).size, 1);
});
