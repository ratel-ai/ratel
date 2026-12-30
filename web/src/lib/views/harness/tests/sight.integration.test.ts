import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { getPrompt } from "@/lib/catalog/agent-config/queries";
import { traceTurns } from "@/lib/ledger/schema";
import type { ProjectNotice } from "@/lib/views/alerts/notices";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { loadResults } from "../improved";
import { liveTextsOf } from "../live-texts";
import { playbookSection } from "../playbook";
import {
  insertHarnessRun,
  livePlaybookOf,
  servedPlaybookOf,
  servedTexts,
  storeCandidate,
} from "../queries";
import { harnessRuns, harnessShipments } from "../schema";
import { shipHarnessCandidate, shipStatesOf } from "../ship";
import { lookAtLiveTexts, projectsToLookAt, type SightDeps } from "../sight";
import { startHarnessRun } from "../start";
import type { LiveScores } from "../track";
import type { Playbook } from "../types";
import { markLive, takeBack } from "../way-back";
import { freeFunds, seedPrompt } from "./test-support";

/** What Ratel sees of a copied text, and what a person does with it. The traces are fakes. */

const START = Date.UTC(2026, 10, 2);
const BEFORE =
  "You are the support agent of a shop. Answer in short sentences, and be polite to each customer. Never promise a refund that the rules do not allow.";
const TEXT = `${BEFORE} Look up the order before you answer a question about it.`;
const HOUR = 60;
const DAY = 24 * HOUR;
const at = (minute: number) => new Date(START + minute * 60_000);

const lessons = (...texts: string[]): Playbook => ({
  items: texts.map((text) => ({ id: text.slice(0, 40), text, helpful: 1, harmful: 0 })),
});
const side = (passed: number, runs: number) => ({ passed, runs, passRate: runs && passed / runs });

async function setup({ inCatalog = false } = {}) {
  const { db } = await createEvalsDb();
  const prompt = inCatalog ? await seedPrompt(db) : null;
  const systems = new Map<string, string | null>();
  const told: ProjectNotice[] = [];
  let minute = 0;
  let sides = { before: side(0, 0), after: side(0, 0) };
  let mayRead = true;
  const now = () => at(minute);
  const deps: SightDeps = {
    db,
    now,
    scores: async (): Promise<LiveScores> => ({
      total: sides,
      scorers: [],
      afterAny: sides.after.runs,
    }),
    readContent: async () => mayRead,
    systems: async (_projectId, ids) => {
      const rows = await db.select().from(traceTurns);
      return new Map(
        rows
          .filter(({ id }: { id: string }) => ids.includes(id))
          .map(({ id, startedAt }: { id: string; startedAt: Date }) => [
            id,
            { startedAt, system: systems.get(id) ?? null },
          ]),
      );
    },
    tell: async (notice) => {
      told.push(notice);
    },
  };
  const person = { db, enabled: async () => true, now };
  /** A finished round of the part with this candidate. */
  const round = async (learned: string | Playbook) => {
    const catalog = prompt && (await getPrompt(PROJECT_ID, prompt.id, db));
    const live = await livePlaybookOf(PROJECT_ID, db);
    const isPrompt = typeof learned === "string";
    const open = await insertHarnessRun(
      {
        projectId: PROJECT_ID,
        organizationId: ORGANIZATION_ID,
        ...(prompt && catalog
          ? {
              promptId: prompt.id,
              promptName: "support",
              baseVersionId: prompt.versionId,
              baseVersion: catalog.version,
            }
          : {}),
        baseText: BEFORE,
        basePlaybook: live?.playbook ?? null,
        basePlaybookVersion: live?.version ?? null,
        part: isPrompt ? "prompt" : "playbook",
        methods: [isPrompt ? "gepa" : "ace"],
        seed: "s",
        startedBy: "user-1",
        createdAt: now(),
      },
      db,
    );
    const candidate = isPrompt
      ? await storeCandidate(open, "gepa", { kind: "prompt", text: learned, summary: "" }, db)
      : await storeCandidate(open, "ace", { kind: "playbook", playbook: learned, summary: "" }, db);
    assert.ok(candidate);
    const [run] = await db
      .update(harnessRuns)
      .set({ status: "completed", finishedAt: now() })
      .where(eq(harnessRuns.id, open.id))
      .returning();
    return {
      run,
      candidate,
      input: { projectId: PROJECT_ID, candidateId: candidate.id, actor: "user-1" },
    };
  };
  type Round = Awaited<ReturnType<typeof round>>;
  return {
    db,
    told,
    person,
    round,
    prompt,
    /** One task a minute, with this system prompt in its trace. */
    tasks: async (count: number, system: string | null) => {
      const first = minute + 1;
      for (let one = 0; one < count; one += 1) {
        minute += 1;
        const [row] = await db
          .insert(traceTurns)
          .values({
            projectId: PROJECT_ID,
            sessionId: `s-${minute}`,
            turnKey: `otlp:t-${minute}`,
            turnSource: "otlp",
            lane: "otlp",
            status: "closed",
            startedAt: at(minute),
            endedAt: at(minute + 0.5),
            lastReceivedAt: at(minute),
          })
          .returning({ id: traceTurns.id });
        systems.set(row.id, system);
      }
      return at(first);
    },
    wait: (minutes: number) => {
      minute += minutes;
    },
    look: () => {
      minute += 10;
      return lookAtLiveTexts(PROJECT_ID, deps);
    },
    quality: (before: [number, number], after: [number, number]) => {
      sides = { before: side(...before), after: side(...after) };
    },
    noConsent: () => {
      mayRead = false;
    },
    live: async ({ candidate }: Round) => (await liveTextsOf([candidate.id], db))[0],
    stateOf: async ({ run, candidate }: Round) =>
      (await shipStatesOf(run, [candidate], db)).get(candidate.id),
    startNext: async (part: "prompt" | "playbook") => {
      const started = await startHarnessRun(
        {
          subject: { projectId: PROJECT_ID, organizationId: ORGANIZATION_ID },
          part,
          ...(prompt && part === "prompt" ? { promptId: prompt.id } : {}),
          startedBy: "user-1",
        },
        { ...person, funds: freeFunds, queue: async () => {} },
      );
      assert.ok(started.ok, JSON.stringify(started));
      return started.run;
    },
  };
}

test("a copied prompt is live from its first task, when enough tasks have it, and the next round starts from it", async () => {
  const t = await setup();
  const round = await t.round(TEXT);
  await t.tasks(5, BEFORE);
  assert.deepEqual(await t.look(), { seen: 0, gone: 0, compared: 0 });
  const first = await t.tasks(2, `Today is Monday. ${TEXT}`);
  await t.look();
  assert.equal(await t.live(round), undefined, "two tasks can be a test");
  await t.tasks(1, `Today is Tuesday. ${TEXT}`);
  assert.deepEqual(await t.look(), { seen: 1, gone: 0, compared: 1 });
  const live = await t.live(round);
  assert.deepEqual(
    [live?.how, live?.match, live?.liveAt, live?.endedAt],
    ["seen", "exact", first, null],
  );
  assert.equal((await t.stateOf(round))?.state, "live");
  const next = await t.startNext("prompt");
  assert.equal(next.baseText, TEXT);
  assert.deepEqual((await servedTexts(next, t.db)).toSorted(), [BEFORE, TEXT].toSorted());
});

test("a copy with small edits is a close match, and the edited text is the one that is live", async () => {
  const t = await setup({ inCatalog: true });
  const round = await t.round(TEXT);
  const edited = TEXT.replace("polite", "kind");
  await t.tasks(3, edited);
  await t.look();
  const live = await t.live(round);
  assert.deepEqual([live?.match, live?.editedText], ["close", edited]);
  const next = await t.startNext("prompt");
  assert.equal(next.baseText, edited, "the Catalog still has the text from before");
});

test("a copied playbook is found, is the base of the next round, and is not served by Ratel", async () => {
  const t = await setup();
  const playbook = lessons("Read the refund rules before you say yes or no to a refund.");
  const round = await t.round(playbook);
  const first = await t.tasks(3, `${BEFORE}\n\n${playbookSection(playbook)}`);
  await t.look();
  const live = await t.live(round);
  assert.deepEqual([live?.how, live?.match, live?.liveAt], ["seen", "exact", first]);
  const next = await t.startNext("playbook");
  assert.deepEqual([next.basePlaybook, next.basePlaybookVersion], [playbook, 1]);
  assert.equal(await servedPlaybookOf(PROJECT_ID, t.db), null);
});

test("a person marks a text as live when the traces hold no prompt, or Ratel may not read them", async () => {
  const t = await setup();
  const round = await t.round(TEXT);
  await t.tasks(5, null);
  t.noConsent();
  await t.look();
  assert.equal(await t.live(round), undefined);
  assert.equal((await t.stateOf(round))?.canMark, true);
  const marked = await markLive(round.input, t.person);
  assert.ok(marked.ok && !marked.already);
  assert.ok(await markLive(round.input, t.person).then((one) => one.ok && one.already));
  assert.deepEqual(
    [marked.live.how, marked.live.match, marked.live.liveBy],
    ["marked", null, "user-1"],
  );
  await t.tasks(25, null);
  t.wait(2 * DAY);
  await t.look();
  assert.equal((await t.live(round))?.endedAt, null, "no trace says that it is gone");
  assert.equal((await t.startNext("prompt")).baseText, TEXT);
});

test("a copy that leaves the traces is gone after a day, from its last task", async () => {
  const t = await setup();
  const round = await t.round(TEXT);
  await t.tasks(4, TEXT);
  await t.look();
  await t.tasks(25, BEFORE);
  await t.look();
  assert.equal((await t.live(round))?.endedAt, null, "a day did not go by");
  t.wait(DAY);
  await t.tasks(3, BEFORE);
  assert.equal((await t.look()).gone, 1);
  const live = await t.live(round);
  assert.deepEqual([live?.endedHow, live?.endedAt], ["gone", at(4.5)]);
});

test("a newer copy takes the place of the one before it, and an old task does not bring it back", async () => {
  const t = await setup();
  const first = await t.round(TEXT);
  await t.tasks(4, TEXT);
  await t.look();
  const newer = `${TEXT} Say the date of the delivery.`;
  const second = await t.round(newer);
  await t.tasks(2, TEXT);
  const since = await t.tasks(4, newer);
  await t.look();
  assert.deepEqual(
    [(await t.live(first))?.endedHow, (await t.live(second))?.liveAt],
    ["replaced", since],
  );
  await t.tasks(1, TEXT);
  await t.tasks(4, newer);
  await t.look();
  assert.equal((await t.live(second))?.endedAt, null);
  assert.equal((await liveTextsOf([first.candidate.id], t.db)).length, 1);
});

test("a worse copy warns once, and the person puts the old text back and says so", async () => {
  const t = await setup();
  const round = await t.round(TEXT);
  await t.tasks(4, TEXT);
  t.quality([90, 100], [20, 50]);
  await t.look();
  await t.look();
  const live = await t.live(round);
  assert.deepEqual(
    [live?.verdict, live?.sides?.after.passRate, live?.comparedAt],
    ["worse", 0.4, null],
  );
  assert.deepEqual(new Set(t.told.map(({ key }) => key)), new Set([`harness-worse:${live?.id}`]));
  assert.match(t.told[0]?.text ?? "", /40% of the tasks pass, and 90% passed before\. .*copy back/);
  assert.equal((await t.live(round))?.endedAt, null, "Ratel changes nothing by itself");
  const back = await takeBack(round.input, t.person);
  assert.ok(back.ok);
  assert.deepEqual([back.version, (await t.live(round))?.endedHow], [null, "taken_back"]);
  const again = await takeBack(round.input, t.person);
  assert.ok(!again.ok && again.code === "not_live");
  assert.equal((await t.startNext("prompt")).baseText, "", "the traces say what the prompt is");
});

test("the comparison ends after 7 days, and says when nothing clearly changed", async () => {
  const t = await setup();
  const round = await t.round(TEXT);
  await t.tasks(4, TEXT);
  t.quality([90, 100], [44, 50]);
  await t.look();
  assert.deepEqual(
    [(await t.live(round))?.verdict, (await t.live(round))?.comparedAt],
    ["no_change", null],
  );
  t.wait(7 * DAY);
  await t.look();
  assert.ok((await t.live(round))?.comparedAt);
  assert.deepEqual(t.told, []);
});

test("a shipped prompt goes back as a new version of the Catalog, and both stay in its history", async () => {
  const t = await setup({ inCatalog: true });
  assert.ok(t.prompt);
  const round = await t.round(TEXT);
  assert.ok((await shipHarnessCandidate(round.input, t.person)).ok);
  assert.deepEqual([(await t.live(round))?.how, (await t.live(round))?.version], ["shipped", 2]);
  const old = await getPrompt(PROJECT_ID, t.prompt.id, t.db);
  assert.equal(old?.text, TEXT);
  const back = await takeBack(round.input, t.person);
  assert.ok(back.ok);
  assert.equal(back.version, 3);
  const live = await getPrompt(PROJECT_ID, t.prompt.id, t.db);
  assert.deepEqual([live?.version, live?.text], [3, "You are a support agent."]);
  assert.equal((await t.stateOf(round))?.state, "ended");
});

test("a shipped playbook goes back to the one before it, and with none to no playbook", async () => {
  const t = await setup();
  const first = await t.round(lessons("Say the date."));
  assert.ok((await shipHarnessCandidate(first.input, t.person)).ok);
  t.wait(HOUR);
  const second = await t.round(lessons("Say the date.", "Say the price."));
  assert.ok((await shipHarnessCandidate(second.input, t.person)).ok);
  t.wait(HOUR);
  const back = await takeBack(second.input, t.person);
  assert.ok(back.ok);
  assert.equal(back.version, 3);
  for (const read of [servedPlaybookOf, livePlaybookOf]) {
    const live = await read(PROJECT_ID, t.db);
    assert.deepEqual([live?.version, live?.playbook.items.length], [3, 1]);
  }
  t.wait(HOUR);
  const none = await takeBack(first.input, t.person);
  assert.ok(none.ok);
  assert.equal(none.version, null);
  assert.equal(await servedPlaybookOf(PROJECT_ID, t.db), null);
  assert.equal(await livePlaybookOf(PROJECT_ID, t.db), null);
  const open = (await t.db.select().from(harnessShipments)).filter(
    ({ endedAt }: { endedAt: Date | null }) => !endedAt,
  );
  assert.equal(open.length, 0);
});

test("a result that is live by hand waits for nobody, and a project is looked at every 10 minutes", async () => {
  const t = await setup();
  const round = await t.round(TEXT);
  const due = (minutes: number) =>
    projectsToLookAt(new Date(t.person.now().getTime() + minutes * 60_000), 10, t.db);
  assert.deepEqual(await due(0), [PROJECT_ID]);
  await t.tasks(3, TEXT);
  await t.look();
  assert.deepEqual([await due(5), await due(11)], [[], [PROJECT_ID]]);
  const [result] = await loadResults(PROJECT_ID, 5, t.db);
  assert.equal(result?.run.id, round.run.id);
  assert.equal(result?.ship.history.length, 1);
});
