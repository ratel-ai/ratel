import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { BuildProgress } from "@/components/console/sandboxes/create/BuildProgress";
import {
  buildStages,
  type SandboxBuildPage,
  type SlackNotifyOptions,
} from "@/lib/views/repositories";
import { renderWithRouter } from "../settings/test-support";

/** The notify card of the build page: the DM when it can be sent, else a channel with a true reason. */

const BUILD: SandboxBuildPage = {
  id: "0b6f4c2e-9a51-4d1e-8f3a-2c7d5e9b1a00",
  codeAgentId: "1b6f4c2e-9a51-4d1e-8f3a-2c7d5e9b1a00",
  kind: "simulated",
  commitSha: "a".repeat(40),
  name: "support",
  repository: "acme/agents",
  state: "building",
  reason: null,
  reasonText: null,
  tracesNeeded: null,
  started: true,
  createdAt: "2026-11-30T09:00:00.000Z",
  log: null,
  notify: null,
  notifiedAt: null,
  notifyError: null,
  sandboxName: null,
};

function card(dm: SlackNotifyOptions["dm"], build: SandboxBuildPage = BUILD): string {
  return renderWithRouter(
    createElement(BuildProgress, {
      projectId: "p1",
      build,
      stages: buildStages(build),
      slack: {
        connected: true,
        dm,
        channels: [{ id: "C0000007", name: "builds", isPrivate: false }],
      },
      slackSettingsHref: "/org/acme/settings/slack",
      sandboxHref: null,
      canWrite: true,
    }),
  );
}

test("a DM that can be sent is one checkbox, with no channel select", () => {
  const html = card("available");
  assert.match(html, /Private Slack DM/);
  assert.doesNotMatch(html, /aria-label="Slack channel"/);
});

test("no email known: the channel select and a line that says Ratel has no email", () => {
  const html = card("no_email");
  assert.match(html, /aria-label="Slack channel"/);
  assert.match(html, /Ratel has no email for your account/);
  assert.doesNotMatch(html, /in the Slack workspace/, "not the not_in_workspace line");
  assert.doesNotMatch(html, /Private Slack DM/);
});

test("an email Slack does not find, and an install without the DM scopes, each say why", () => {
  assert.match(card("not_in_workspace"), /your email in the Slack workspace/);
  assert.match(card("reconnect_needed"), /needs Slack connected again/);
});

test("a source build has the same three stages and says that Ratel builds the image of its commit", () => {
  const html = card("available", { ...BUILD, kind: "source" });
  for (const stage of ["Setting up", "Building", "Ready"]) assert.match(html, new RegExp(stage));
  assert.match(html, /Ratel builds the image of aaaaaaa, then checks it\./);
  assert.doesNotMatch(html, /from the code and the traces/);
});
