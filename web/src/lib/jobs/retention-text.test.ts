import assert from "node:assert/strict";
import { test } from "node:test";
import { retentionText } from "@/components/console/org/RetentionSection";

const days = { spans: 90, logs: 90 };

test("an upgraded install says retention is off, why, and what to set", () => {
  const text = retentionText({ enabled: false, why: "upgraded-install" }, days);
  assert.equal(text.warn, true);
  assert.match(text.title, /^Off: this install had data before retention became the default/);
  assert.match(text.body, /DATA_RETENTION_ENABLED=1 to delete spans and logs older than 90 days/);
});

test("a new install says what it deletes and how to keep everything", () => {
  const text = retentionText({ enabled: true, why: "new-install" }, days);
  assert.equal(text.warn, false);
  assert.match(text.body, /deletes spans and logs older than 90 days/);
  assert.match(text.body, /DATA_RETENTION_ENABLED=0/);
});

test("different span and log days are both named; a setting of 0 is quiet", () => {
  const text = retentionText({ enabled: true, why: "setting" }, { spans: 90, logs: 14 });
  assert.match(text.body, /spans older than 90 days and logs older than 14 days/);
  assert.equal(retentionText({ enabled: false, why: "setting" }, days).warn, false);
});
