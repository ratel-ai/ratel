import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_FACTS, templateCards } from "@/lib/views/dashboards/templates/data";
import type { TemplateCard } from "@/lib/views/dashboards/templates/types";
import { dashboardChoices, ownDashboardName } from "./dashboard-choices";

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

test("the step proposes only the templates the project's data fills", () => {
  const choices = dashboardChoices([
    card({ id: "cost", name: "Cost" }),
    card({ id: "quality", name: "Quality", has: false, missing: ["No scores yet"] }),
    card({ id: "by-customer", name: "By customer", property: true }),
  ]);
  assert.deepEqual(
    choices.map((choice) => choice.id),
    ["cost"],
    "no template without its data, none that asks for a property first",
  );
});

test("a project with no data gets no template", () => {
  const empty = dashboardChoices(templateCards(NO_FACTS));
  assert.deepEqual(empty, []);
});

test("at most four, each with its name and what it shows", () => {
  const many = dashboardChoices(
    Array.from({ length: 7 }, (_, i) => card({ id: `t${i}`, name: `T${i}`, description: `D${i}` })),
  );
  assert.equal(many.length, 4);
  assert.deepEqual(many[0], { id: "t0", name: "T0", description: "D0" });
});

test("one's own dashboard is named as typed, or not at all", () => {
  assert.equal(ownDashboardName("  Support desk  "), "Support desk");
  assert.equal(ownDashboardName("   "), null);
});
