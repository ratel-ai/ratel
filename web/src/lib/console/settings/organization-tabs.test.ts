import assert from "node:assert/strict";
import { test } from "node:test";
import { organizationSettingsTabsFor } from "./organization-tabs";

const labels = (role: "admin" | "member", hasDangerPage: boolean, slackApp = false) =>
  organizationSettingsTabsFor("acme", { role, hasDangerPage, slackApp }).map((tab) => tab.label);

test("Danger zone is a tab for an admin when the edition has the page", () => {
  assert.deepEqual(labels("admin", true), ["General", "Danger zone"]);
});

test("a member sees General only, as upstream's layout passes danger: isAdmin", () => {
  assert.deepEqual(labels("member", true), ["General"]);
});

test("without the edition's page nobody gets the tab, an admin neither", () => {
  assert.deepEqual(labels("admin", false), ["General"]);
});

test("Models comes after General where the edition has the page, for every reader", () => {
  const tabs = (role: "admin" | "member") =>
    organizationSettingsTabsFor("acme", {
      role,
      hasDangerPage: true,
      slackApp: role === "admin",
      ratelCloud: true,
      hasModelsPage: true,
    }).map((tab) => [tab.label, tab.href]);
  assert.deepEqual(tabs("admin"), [
    ["General", "/org/acme/settings"],
    ["Models", "/org/acme/settings/models"],
    ["Slack", "/org/acme/settings/slack"],
    ["Ratel Cloud", "/org/acme/settings/ratel-cloud"],
    ["Danger zone", "/org/acme/settings/danger"],
  ]);
  assert.deepEqual(
    tabs("member").map(([label]) => label),
    ["General", "Models", "Ratel Cloud"],
  );
});

test("Slack follows General for a reader who may configure the app", () => {
  assert.deepEqual(labels("admin", true, true), ["General", "Slack", "Danger zone"]);
});

test("Ratel Cloud is a tab for every reader when the install may connect to Ratel Cloud", () => {
  const tabs = (role: "admin" | "member") =>
    organizationSettingsTabsFor("acme", {
      role,
      hasDangerPage: true,
      slackApp: role === "admin",
      ratelCloud: true,
    });
  assert.deepEqual(
    tabs("admin").map((tab) => tab.label),
    ["General", "Slack", "Ratel Cloud", "Danger zone"],
  );
  assert.deepEqual(
    tabs("member").map((tab) => tab.label),
    ["General", "Ratel Cloud"],
  );
  assert.equal(tabs("member")[1]?.href, "/org/acme/settings/ratel-cloud");
});
