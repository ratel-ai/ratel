import assert from "node:assert/strict";
import { test } from "node:test";
import { SEVERITIES } from "@/lib/agents/cards/domain";
import type { EventStore } from "./store";
import type { CollectWindow, EventSource } from "./types";

/**
 * The contract every event source keeps, run by each adapter's own test with its seeded data
 * (spec 5.1: a new source is a plug-in). A source emits only for the projects it is given, keeps
 * each event inside the window, gives the same happening the same dedupe key on every collect, and
 * so is written to the outbox once.
 */

export type ContractSetup = {
  source: () => EventSource;
  store: () => Pick<EventStore, "record">;
  /** A window over seeded data in which the source emits at least one event. */
  window: () => CollectWindow;
  /** A seeded project with data, left out of `window().projects`. */
  otherProjectId: string;
  /** The type prefix of the source's events, as `alert.`. */
  typePrefix: string;
};

export function eventSourceContract(name: string, setup: ContractSetup): void {
  test(`${name}: emits well-formed events inside the window`, async () => {
    const window = setup.window();
    const events = await setup.source().collect(window);
    assert.ok(events.length > 0, "the seeded window has events");
    const projects = new Map(window.projects.map((p) => [p.projectId, p.organizationId]));
    for (const event of events) {
      assert.equal(event.source, setup.source().name);
      assert.ok(event.type.startsWith(setup.typePrefix), event.type);
      assert.ok(SEVERITIES.includes(event.severity), event.severity);
      assert.ok(event.dedupeKey.length > 0);
      assert.equal(event.organizationId, projects.get(event.projectId));
      assert.ok(event.occurredAt.getTime() > window.since.getTime(), "after since");
      assert.ok(event.occurredAt.getTime() <= window.now.getTime(), "not after now");
      assert.ok(Array.isArray(event.subjects));
    }
  });

  test(`${name}: emits nothing for a project it is not given`, async () => {
    const events = await setup.source().collect(setup.window());
    assert.equal(
      events.some((event) => event.projectId === setup.otherProjectId),
      false,
    );
  });

  test(`${name}: the same happening has the same dedupe key and is written once`, async () => {
    const first = await setup.source().collect(setup.window());
    const second = await setup.source().collect(setup.window());
    assert.deepEqual(
      second.map((event) => event.dedupeKey).sort(),
      first.map((event) => event.dedupeKey).sort(),
    );
    assert.equal(new Set(first.map((e) => `${e.projectId}:${e.dedupeKey}`)).size, first.length);
    const written = await setup.store().record(first);
    assert.equal(written, first.length);
    assert.equal(await setup.store().record(second), 0, "a second collect writes nothing");
  });

  test(`${name}: no project, no event`, async () => {
    assert.deepEqual(await setup.source().collect({ ...setup.window(), projects: [] }), []);
  });
}
