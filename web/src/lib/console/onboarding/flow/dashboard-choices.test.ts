import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_FACTS, templateCards } from "@/lib/views/dashboards/templates/data";
import type { TemplateCard } from "@/lib/views/dashboards/templates/types";
import { dashboardChoices, dashboardTitleFrom, ownDashboardName } from "./dashboard-choices";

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

test("the step proposes the templates page's templates, the ones the data fills first", () => {
  const choices = dashboardChoices([
    card({ id: "quality", name: "Quality", has: false, missing: ["No scores yet"] }),
    card({ id: "cost", name: "Cost" }),
    card({ id: "by-customer", name: "By customer", property: true }),
  ]);
  assert.deepEqual(
    choices.map((choice) => [choice.id, choice.missing]),
    [
      ["cost", []],
      ["quality", ["No scores yet"]],
    ],
    "none that asks for a property first; one without its data says what it lacks",
  );
});

test("the step shows at most three templates under the describe field, the filled ones first", () => {
  const empty = dashboardChoices(templateCards(NO_FACTS));
  assert.equal(empty.length, 3, "a short pick, not the whole catalog");
  assert.ok(
    empty.some((choice) => choice.missing.length > 0),
    "with no data, a template says why",
  );
  const many = dashboardChoices([
    card({ id: "a", has: false, missing: ["No traces yet"] }),
    card({ id: "b" }),
    card({ id: "c" }),
    card({ id: "d" }),
  ]);
  assert.deepEqual(
    many.map((choice) => choice.id),
    ["b", "c", "d"],
  );
});

test("a dashboard described in words gets a short title from them", () => {
  assert.equal(dashboardTitleFrom("  cost and errors by model  "), "Cost and errors by model");
  assert.equal(dashboardTitleFrom("errors\nand more"), "Errors");
  const long = dashboardTitleFrom(
    "show me cost per model and the slowest tools and the error rate per environment each day",
  );
  assert.ok(long.length <= 60, long);
  assert.ok(!long.endsWith(" "), long);
  assert.equal(dashboardTitleFrom("   "), "");
});

test("each choice has its name and what it shows", () => {
  const [first] = dashboardChoices([card({ id: "t0", name: "T0", description: "D0" })]);
  assert.deepEqual(first, { id: "t0", name: "T0", description: "D0", missing: [] });
});

test("one's own dashboard is named as typed, or not at all", () => {
  assert.equal(ownDashboardName("  Support desk  "), "Support desk");
  assert.equal(ownDashboardName("   "), null);
});
