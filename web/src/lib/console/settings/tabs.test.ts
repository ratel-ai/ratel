import assert from "node:assert/strict";
import { test } from "node:test";
import {
  organizationSettingsRoot,
  organizationSettingsTabs,
  projectSettingsRoot,
  projectSettingsTabs,
  withQuery,
} from "@/lib/console/settings/tabs";

test("project settings tabs are URLs, with General matching its path exactly", () => {
  const tabs = projectSettingsTabs("p 1");
  assert.deepEqual(
    tabs.map((tab) => [tab.label, tab.href, tab.exact ?? false]),
    [
      ["General", "/project/p%201/settings", true],
      ["API keys", "/project/p%201/settings/api-keys", false],
      ["Notifications", "/project/p%201/settings/notifications", false],
      ["Developer", "/project/p%201/settings/developer", false],
      ["Danger zone", "/project/p%201/settings/danger", false],
    ],
  );
  assert.equal(projectSettingsRoot("p 1"), "/project/p%201/settings");
});

test("Privacy is a tab only where PII Redaction is available, after API keys", () => {
  assert.deepEqual(
    projectSettingsTabs("p1", { privacy: true }).map((tab) => [tab.label, tab.href]),
    [
      ["General", "/project/p1/settings"],
      ["API keys", "/project/p1/settings/api-keys"],
      ["Privacy", "/project/p1/settings/privacy"],
      ["Notifications", "/project/p1/settings/notifications"],
      ["Developer", "/project/p1/settings/developer"],
      ["Danger zone", "/project/p1/settings/danger"],
    ],
  );
  assert.ok(!projectSettingsTabs("p1", { privacy: false }).some((tab) => tab.label === "Privacy"));
});

test("organization settings show Danger zone only to the admins who can use it", () => {
  assert.deepEqual(
    organizationSettingsTabs("acme", { danger: true }).map((tab) => [tab.label, tab.href]),
    [
      ["General", "/org/acme/settings"],
      ["Danger zone", "/org/acme/settings/danger"],
    ],
  );
  assert.deepEqual(
    organizationSettingsTabs("acme", { danger: false }).map((tab) => tab.label),
    ["General"],
  );
  assert.equal(organizationSettingsRoot("a b"), "/org/a%20b/settings");
});

test("a moved page keeps every query value, repeated keys included", () => {
  assert.equal(withQuery("/x", {}), "/x");
  assert.equal(withQuery("/x", { a: undefined }), "/x");
  assert.equal(withQuery("/x", { tab: "dropped", range: "30d" }), "/x?tab=dropped&range=30d");
  assert.equal(
    withQuery("/x", { type: ["search", "invoke_end"] }),
    "/x?type=search&type=invoke_end",
  );
  assert.equal(withQuery("/x", { event: "evt/1 2" }), "/x?event=evt%2F1+2");
});

test("the Repositories tab shows only with githubRepositories on, before Danger zone", () => {
  const labels = (repositories: boolean) =>
    projectSettingsTabs("p1", { repositories }).map((tab) => tab.label);
  assert.ok(!labels(false).includes("Repositories"));
  assert.deepEqual(labels(true).slice(-2), ["Repositories", "Danger zone"]);
  assert.equal(
    projectSettingsTabs("p1", { repositories: true }).find((tab) => tab.label === "Repositories")
      ?.href,
    "/project/p1/settings/repositories",
  );
});

test("each settings section has its icon and one short line for the shell", () => {
  const sections = [
    ...projectSettingsTabs("p1", { repositories: true }),
    ...organizationSettingsTabs("acme", { danger: true }),
  ];
  assert.deepEqual(
    projectSettingsTabs("p1", { repositories: true }).map((tab) => [tab.label, tab.icon]),
    [
      ["General", "general"],
      ["API keys", "api-keys"],
      ["Notifications", "notifications"],
      ["Developer", "developer"],
      ["Repositories", "repositories"],
      ["Danger zone", "danger"],
    ],
  );
  assert.deepEqual(
    organizationSettingsTabs("acme", { danger: true }).map((tab) => tab.icon),
    ["organization", "danger"],
  );
  for (const section of sections) {
    assert.match(section.description, /^[A-Z][^.]*\.$/, `${section.label}: one sentence`);
    assert.ok(section.description.length <= 70, `${section.label}: fits one line`);
  }
});
