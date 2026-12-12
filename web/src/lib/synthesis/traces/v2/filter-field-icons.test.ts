import assert from "node:assert/strict";
import { test } from "node:test";
import { FILTER_FIELD_ICONS } from "@/components/console/traces/filter-field-icons";

test("every Filter menu field has an icon component", () => {
  const ids = Object.keys(FILTER_FIELD_ICONS);
  assert.ok(ids.length >= 16);
  for (const id of ids) {
    const icon = FILTER_FIELD_ICONS[id as keyof typeof FILTER_FIELD_ICONS];
    assert.ok(
      icon && (typeof icon === "function" || typeof icon === "object"),
      `${id} has no icon`,
    );
  }
  for (const id of ["status", "model", "tool", "release", "commit", "cost", "tokens"]) {
    assert.ok(id in FILTER_FIELD_ICONS, `${id} has no icon`);
  }
});
