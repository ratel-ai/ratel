import assert from "node:assert/strict";
import { test } from "node:test";
import { cardEffects } from "./effects";

const ALERT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applied = (operationId: string, params: Record<string, unknown>, result: unknown) => ({
  status: "resolved",
  outcome: "accepted" as const,
  action: { operationId, params },
  result,
});

test("an alert created by an accepted card: its row, new, with its name for a row of its own", () => {
  const card = applied(
    "change_alert",
    { action: "create", alert: { name: "Refund errors" } },
    { action: "create", alertId: ALERT, alert: { name: "Refund errors" } },
  );
  assert.deepEqual(cardEffects(card), [
    { entity: `alert:${ALERT}`, change: "created", label: "Refund errors" },
  ]);
});

test("an alert changed or deleted: its row, updated or resolved", () => {
  const update = applied("change_alert", { action: "pause", alertId: ALERT }, { alertId: ALERT });
  assert.deepEqual(cardEffects(update), [{ entity: `alert:${ALERT}`, change: "updated" }]);
  const gone = applied("change_alert", { action: "delete", alertId: ALERT }, { alertId: ALERT });
  assert.deepEqual(cardEffects(gone), [{ entity: `alert:${ALERT}`, change: "resolved" }]);
});

test("nothing for a card not applied, or an operation the column does not show", () => {
  const open = { ...applied("change_alert", { action: "create" }, null), status: "open" };
  assert.deepEqual(cardEffects(open), []);
  assert.deepEqual(cardEffects(applied("change_scorer", {}, { id: "s1" })), []);
  assert.deepEqual(
    cardEffects({ status: "resolved", outcome: null, action: null, result: null }),
    [],
  );
});
