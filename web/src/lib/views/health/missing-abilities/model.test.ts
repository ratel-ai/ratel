import assert from "node:assert/strict";
import { test } from "node:test";
import { missingAbilityOf } from "@/lib/readings/trace-signals/outcomes/refusal-reading";
import { groupAbilities, missingAbilityRows, type RefusedTask, stillCovered } from "./model";

/** Tasks from made-up replies, each in a session of its own. */
let made = 0;
const refused = (reply: string, times = 1): RefusedTask[] =>
  Array.from({ length: times }, () => {
    made += 1;
    return {
      taskId: `t${made}`,
      sessionId: `s${made}`,
      endedAt: new Date(Date.UTC(2026, 0, 1, 0, made)),
      ability: missingAbilityOf(reply),
    };
  });
const rowsOf = (tasks: readonly RefusedTask[], mayRead = true) =>
  missingAbilityRows(groupAbilities(tasks, 5), {
    windowDays: 30,
    mayRead,
    idOf: (key) => `missing_ability:${key === "other" ? key : "hash"}`,
  });

test("one group per ability, and every task is counted once", () => {
  const tasks = [
    ...refused("I can't book equipment rentals. Please ask the yard.", 5),
    ...refused("Booking rentals isn't something I can do yet. The yard handles it.", 2),
    ...refused("I'm sorry, but I can't schedule inspections. Please use the portal.", 4),
    ...refused("I can't book inspections. Please use the portal.", 3),
    ...refused("I can't place rental orders. Please ask the yard.", 5),
    ...refused("I can't cancel subscriptions. Please ask an admin.", 4),
    ...refused("I can't do that. Please ask an admin.", 6),
  ];
  const grouped = groupAbilities(tasks, 5);
  assert.deepEqual(
    grouped.groups.map((group) => [group.name, group.tasks.length]),
    [
      ["book equipment rentals", 7],
      ["schedule inspections", 7],
      ["place rental orders", 5],
      [null, 6],
    ],
  );
  assert.deepEqual(grouped.belowMinimum, { tasks: 4, abilities: 1 });
  const listed = grouped.groups.reduce((sum, group) => sum + group.tasks.length, 0);
  assert.equal(listed + grouped.belowMinimum.tasks, tasks.length);
  assert.equal(grouped.tasks, tasks.length);
});

test("a plain object joins its narrower one only when there is one", () => {
  const grouped = groupAbilities(
    [
      ...refused("I can't book equipment rentals. Please ask the yard.", 5),
      ...refused("I can't book car rentals. Please ask the desk.", 5),
      ...refused("I can't book rentals. Please ask the yard.", 5),
    ],
    5,
  );
  assert.deepEqual(grouped.groups.map((group) => group.name).sort(), [
    "book car rentals",
    "book equipment rentals",
    "book rentals",
  ]);
});

test("the minimum counts sessions, not tasks", () => {
  const one = refused("I can't book tables. Please call.", 6).map((task) => ({
    ...task,
    sessionId: "same",
  }));
  const grouped = groupAbilities(one, 5);
  assert.equal(grouped.groups.length, 0);
  assert.deepEqual(grouped.belowMinimum, { tasks: 6, abilities: 1 });
});

test("a row names the ability and a change; without content access no word of a reply is in it", () => {
  const tasks = [
    ...refused("I can't book equipment rentals. Please ask the yard.", 5),
    ...refused("I can't do that. Please ask an admin.", 5),
  ];
  const [row, other] = rowsOf(tasks);
  assert.equal(
    row?.title,
    "People ask to book equipment rentals, but the agent has no tool for it",
  );
  assert.match(row?.suggestion.what ?? "", /tool to book equipment rentals, or tell people/);
  assert.equal(other?.title, "Other things the agent cannot do");
  const withheld = rowsOf(tasks, false);
  assert.equal(/book|rental|yard/i.test(JSON.stringify(withheld)), false);
  assert.deepEqual(
    withheld.map((one) => [one.tasks, one.withheld]),
    [
      [5, true],
      [5, false],
    ],
  );
});

test("no tool to build is linked for an ability another tool covers", () => {
  const grouped = groupAbilities(
    refused("I can't book equipment rentals. Please ask the yard.", 5),
    5,
  );
  const newest = grouped.groups[0]!.lastSeenAt;
  const fixable = (coveredAt?: Date) =>
    missingAbilityRows(grouped, {
      windowDays: 30,
      mayRead: true,
      idOf: () => "missing_ability:hash",
      recent: { since: new Date(0), minSessions: 5 },
      coveredAt: () => coveredAt,
    })[0]?.hasFix;
  assert.equal(fixable(), true);
  assert.equal(fixable(newest), false);
  assert.equal(fixable(new Date(0)), true, "refused in five sessions since: listed again");
});

test("a tool a draft found counts as doing it until as many new sessions as an issue needs are refused", () => {
  const at = new Date("2026-12-20T00:00:00Z");
  const task = (n: number, minutes: number) => ({
    taskId: `t${n}`,
    sessionId: `s${n}`,
    endedAt: new Date(at.getTime() + minutes * 60_000),
    ability: null,
  });
  const before = [1, 2, 3, 4, 5, 6].map((n) => task(n, -n));
  const after = (count: number) => Array.from({ length: count }, (_, n) => task(10 + n, n + 1));
  assert.equal(stillCovered({ tasks: before }, at, 5), true);
  assert.equal(stillCovered({ tasks: [...before, ...after(4)] }, at, 5), true);
  assert.equal(stillCovered({ tasks: [...before, ...after(5)] }, at, 5), false);
  assert.equal(stillCovered({ tasks: before }, undefined, 5), false, "no draft found a tool");
});
