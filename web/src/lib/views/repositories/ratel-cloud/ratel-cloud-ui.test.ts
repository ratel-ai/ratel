import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { SandboxStep } from "@/components/console/sandboxes/create/SandboxStep";
import { RatelCloudSettings } from "@/components/console/settings/RatelCloudSettings";
import { wizardTrail } from "@/lib/console/sandboxes/create-wizard";
import { PROJECT_ID, render, visibleText } from "@/lib/views/tasks/test-support";
import { RATEL_CLOUD_SIMULATED_DISCLOSURE, RATEL_CLOUD_SIMULATED_TITLE } from "./consent";

const AGENT = {
  id: "0b6f4c2e-9a51-4d1e-8f3a-2c7d5e9b1a00",
  name: "support",
  dockerfilePath: null,
  configPath: "ratel.yaml",
  proposedPath: "image" as const,
  setupPrompt: null,
};
const REPOSITORY = {
  repositoryId: 4242,
  fullName: "acme/agents",
  defaultBranch: "main",
  installed: true,
  ciKeySet: false,
  setupPullRequestUrl: null,
};
const CHOICES = {
  goal: "sandbox" as const,
  repo: 4242,
  agent: AGENT.id,
  path: "simulated" as const,
  since: null,
};

/** The rendered markup, kept for a person to look at (`RATEL_UI_OUT`). */
function keep(name: string, html: string) {
  const dir = process.env.RATEL_UI_OUT;
  if (dir) writeFileSync(`${dir}/${name}.html`, html);
}

function step(ratelCloud: { disclosure: string } | null, builderAvailable = false) {
  return render(
    createElement(SandboxStep, {
      projectId: PROJECT_ID,
      trail: wizardTrail(PROJECT_ID, "sandbox", CHOICES),
      choices: CHOICES,
      agent: AGENT,
      repository: REPOSITORY,
      canWrite: true,
      builderAvailable,
      ratelCloud,
    }),
  );
}

test("with a key and the setting off, the Sandbox step offers Simulated with the disclosure and one button", () => {
  const html = step({ disclosure: RATEL_CLOUD_SIMULATED_DISCLOSURE });
  keep("wizard-sandbox-consent", html);
  const text = visibleText(html);
  assert.match(text, /Simulated/);
  assert.match(text, /Turn on Ratel Cloud for this project/);
  assert.ok(text.includes(RATEL_CLOUD_SIMULATED_DISCLOSURE));
  assert.doesNotMatch(text, /Part of Ratel Cloud\./);
  // Continue waits for the setting.
  assert.match(html, /<button[^>]*disabled=""[^>]*>[^<]*(<[^>]+>)*Continue/);
});

test("without a key, the Sandbox step keeps Simulated as a disabled row and has no button", () => {
  const html = step(null);
  keep("wizard-sandbox-no-key", html);
  const text = visibleText(html);
  assert.match(text, /Part of Ratel Cloud/);
  assert.doesNotMatch(text, /Turn on Ratel Cloud/);
});

test("with the setting on and a builder, Simulated is a plain choice", () => {
  const text = visibleText(step(null, true));
  assert.doesNotMatch(text, /Turn on Ratel Cloud/);
  assert.match(text, /Ratel builds it from the code and the traces/);
});

test("the Ratel Cloud section lists each project's switch, what goes to Ratel Cloud, and who turned it on", () => {
  const html = render(
    createElement(RatelCloudSettings, {
      status: {
        available: true,
        state: "connected",
        message: "Connected to the Ratel Cloud organization Acme.",
        url: "https://cloud.ratel.sh",
        organization: "Acme",
        services: [],
        quotas: [],
        sandboxProvider: "ratel",
        choices: [],
      },
      projects: [
        {
          id: PROJECT_ID,
          name: "Support agent",
          setting: {
            on: true,
            turnedOnBy: "ada@example.com",
            turnedOnAt: "2026-12-01T10:00:00.000Z",
            disclosure: RATEL_CLOUD_SIMULATED_DISCLOSURE,
          },
          canWrite: true,
        },
      ],
      disclosure: RATEL_CLOUD_SIMULATED_DISCLOSURE,
      title: RATEL_CLOUD_SIMULATED_TITLE,
    }),
  );
  keep("settings-ratel-cloud", html);
  const text = visibleText(html);
  assert.match(text, /Use Ratel Cloud for simulated sandboxes/);
  assert.match(text, /Support agent/);
  assert.match(text, /Turned on by ada@example.com at 2026-12-01T10:00:00.000Z/);
  assert.ok(text.includes(RATEL_CLOUD_SIMULATED_DISCLOSURE));
});
