import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import {
  CreateGitHubApp,
  GITHUB_GUIDE_URL,
} from "@/components/console/repositories/CreateGitHubApp";
import type { GitHubAppSetupView } from "@/lib/views/repositories/wiring";
import { renderWithRouter } from "../settings/test-support";

function render(setup: GitHubAppSetupView, restricted = false): string {
  return renderWithRouter(createElement(CreateGitHubApp, { setup, restricted }));
}

test("an admin gets the button that posts the manifest to GitHub, and the guide", () => {
  const html = render({ kind: "create", manifest: '{"name":"Ratel"}', state: "s.t" });
  assert.match(html, /Create GitHub App/);
  assert.match(html, /action="https:\/\/github.com\/settings\/apps\/new\?state=s.t"/);
  assert.match(html, /method="post"/);
  assert.match(html, /name="manifest" value="\{&quot;name&quot;:&quot;Ratel&quot;\}"/);
  assert.ok(html.includes(GITHUB_GUIDE_URL));
});

test("a support session cannot press it", () => {
  const html = render({ kind: "create", manifest: "{}", state: "s" }, true);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Create GitHub App/);
});

test("without a key or as a member: what to do, the guide, and no button", () => {
  const key = render({ kind: "needs_key" });
  assert.match(key, /RATEL_SECRET_KEY/);
  assert.doesNotMatch(key, /Create GitHub App/);
  assert.ok(key.includes(GITHUB_GUIDE_URL));
  const member = render({ kind: "admin_only" });
  assert.match(member, /Ask an admin/);
  assert.doesNotMatch(member, /Create GitHub App/);
});

test("the connect card calls it your GitHub App on open source", async () => {
  const { RepositoriesSettings } = await import(
    "@/components/console/repositories/RepositoriesSettings"
  );
  const props = {
    projectId: "p1",
    root: "/project/p1/settings/repositories",
    repositories: { configured: true as const, installations: [], linked: [], available: [] },
    agents: { agents: [], agentKeys: [] },
    pane: { kind: "connection" as const },
    installUrl: "https://github.com/apps/x/installations/new",
    appSetup: { kind: "ready" as const },
    appCreated: false,
    installed: null,
    restricted: false,
    firstBuild: null,
  };
  const own = renderWithRouter(createElement(RepositoriesSettings, { ...props, ownApp: true }));
  assert.match(own, /Install your GitHub App/);
  assert.doesNotMatch(own, /Ratel GitHub App/);
  const cloud = renderWithRouter(createElement(RepositoriesSettings, props));
  assert.match(cloud, /Ratel GitHub App/);
});
