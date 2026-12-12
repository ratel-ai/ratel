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

test("a project with no data still gets every template, each saying what it lacks", () => {
  const empty = dashboardChoices(templateCards(NO_FACTS));
  const all = templateCards(NO_FACTS).filter((card) => !card.property);
  assert.equal(empty.length, all.length);
  assert.ok(empty.length > 4, "the whole catalog, not a short pick");
  assert.ok(
    empty.some((choice) => choice.missing.length > 0),
    "with no data, a template says why",
  );
});

test("each choice has its name and what it shows", () => {
  const [first] = dashboardChoices([card({ id: "t0", name: "T0", description: "D0" })]);
  assert.deepEqual(first, { id: "t0", name: "T0", description: "D0", missing: [] });
});

test("one's own dashboard is named as typed, or not at all", () => {
  assert.equal(ownDashboardName("  Support desk  "), "Support desk");
  assert.equal(ownDashboardName("   "), null);
});
