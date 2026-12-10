import assert from "node:assert/strict";
import { test } from "node:test";
import { pageExamples, pagePlaceholder } from "./examples";

test("each page offers three short examples, at least one that acts on the page", () => {
  for (const page of [
    "overview",
    "traces",
    "traces/:id",
    "explore",
    "dashboards/:id",
    "health",
    "alerts",
    "settings/keys",
    null,
  ]) {
    const examples = pageExamples(page);
    assert.equal(examples.length, 3, String(page));
    assert.ok(
      examples.some((example) => example.acts),
      `${page} shows that the agent acts`,
    );
    for (const example of examples) {
      assert.ok(example.label.length <= 32, `"${example.label}" is short`);
      assert.ok(example.prompt.length > 0);
    }
  }
});

test("the examples follow the page: a dashboard's are about the dashboard, the traces' about traces", () => {
  assert.match(
    pageExamples("dashboards/:id")
      .map((e) => e.prompt)
      .join(" "),
    /dashboard/i,
  );
  assert.match(
    pageExamples("traces")
      .map((e) => e.prompt)
      .join(" "),
    /trace|session/i,
  );
  assert.notDeepEqual(pageExamples("traces"), pageExamples("explore"));
});

test("the box's placeholder says what the agent can do on the page", () => {
  assert.equal(pagePlaceholder("overview"), "Ask, or rearrange this page…");
  assert.equal(pagePlaceholder("traces"), "Ask about these traces, or filter them for you…");
  assert.equal(pagePlaceholder("traces/abc"), "Ask about these traces, or filter them for you…");
  assert.equal(pagePlaceholder("alerts"), "Ask about your alerts, or add one…");
  assert.match(pagePlaceholder("dashboards/123"), /^Ask about .+, or .+…$/);
  assert.equal(pagePlaceholder("settings"), "Ask about this page, or tell me what to change…");
  assert.equal(pagePlaceholder(null), "Ask about this page, or tell me what to change…");
});
