import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_FACTS, templateCards } from "@/lib/views/dashboards/templates/data";
import type { TemplateCard } from "@/lib/views/dashboards/templates/types";
import { suggestedDashboard } from "./suggested-dashboard";

const card = (over: Partial<TemplateCard>): TemplateCard => ({
  id: "t",
  name: "T",
  description: "d",
  category: "cost" as TemplateCard["category"],
  tags: [],
  isDefault: false,
  widgets: [],
  property: false,
  has: true,
  missing: [],
  ...over,
});

test("the first template that the data fills, never one that asks for a property first", () => {
  const suggested = suggestedDashboard([
    card({ id: "quality", has: false, missing: ["No scores yet"] }),
    card({ id: "by-customer", property: true }),
    card({ id: "cost" }),
    card({ id: "errors" }),
  ]);
  assert.equal(suggested?.id, "cost");
});

test("with no data there is one all the same, from the real catalog", () => {
  assert.ok(suggestedDashboard(templateCards(NO_FACTS)));
  assert.equal(suggestedDashboard([]), undefined);
});
