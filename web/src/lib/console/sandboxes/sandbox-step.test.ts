import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { SandboxStep } from "@/components/console/sandboxes/create/SandboxStep";
import { renderWithRouter } from "../settings/test-support";
import { type SandboxChoice, wizardTrail } from "./create-wizard";

/**
 * The Sandbox step: the key and the workflow buttons belong to `Your image` (the customer's CI),
 * and nothing reads as "add a key to get a simulated sandbox".
 */

const AGENT = "0b6f4c2e-9a51-4d1e-8f3a-2c7d5e9b1a00";

const visible = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

function step(
  builderAvailable: boolean,
  path: SandboxChoice | null,
  ciKeySet = false,
): { html: string; text: string } {
  const choices = { repo: 7, agent: AGENT, path, since: null };
  const html = renderWithRouter(
    createElement(SandboxStep, {
      projectId: "p1",
      trail: wizardTrail("p1", "sandbox", choices),
      choices,
      agent: {
        id: AGENT,
        name: "support",
        dockerfilePath: "Dockerfile",
        proposedPath: "simulated",
        setupPrompt: null,
      },
      repository: {
        repositoryId: 7,
        fullName: "acme/agents",
        installed: true,
        ciKeySet,
        setupPullRequestUrl: null,
      },
      canWrite: true,
      builderAvailable,
    }),
  );
  return { html, text: visible(html) };
}

/** The `<input>` of one radio row, by its value. */
function radio(html: string, value: SandboxChoice): string {
  const match = html.match(new RegExp(`<input[^>]*value="${value}"[^>]*>`));
  assert.ok(match, `no radio for ${value}`);
  return match[0];
}

test("without a builder the CI block names the image path, GitHub Actions and RATEL_API_KEY", () => {
  const { text } = step(false, null);
  assert.match(text, /Set up your CI/);
  assert.match(text, /Your GitHub Actions build the image and push it to Ratel\./);
  assert.match(text, /Add RATEL_API_KEY to GitHub Actions/);
  assert.match(text, /Open a pull request with the workflow/);
  assert.doesNotMatch(text, /Set the API key secret/);
});

test("without a builder Simulated is a disabled row with the Cloud line, apart from the buttons", () => {
  const { html, text } = step(false, null);
  assert.match(radio(html, "simulated"), /disabled/);
  assert.doesNotMatch(radio(html, "image"), /disabled/);
  assert.match(radio(html, "image"), /checked/);
  assert.match(text, /Ratel builds it from your code and traces\. Part of Ratel Cloud\./);
  // The Cloud line sits in the option list, before the CI block, never next to the key button.
  const cloud = text.indexOf("Part of Ratel Cloud");
  assert.ok(cloud < text.indexOf("Set up your CI"));
  assert.equal(text.match(/Ratel Cloud/g)?.length, 1);
});

test("a set key shows RATEL_API_KEY is set with Rotate", () => {
  const { text } = step(false, "image", true);
  assert.match(text, /RATEL_API_KEY is set/);
  assert.match(text, /Rotate/);
  assert.doesNotMatch(text, /Add RATEL_API_KEY to GitHub Actions/);
});

test("with a builder both options can be picked and the CI block shows only for Your image", () => {
  const simulated = step(true, "simulated");
  assert.doesNotMatch(radio(simulated.html, "simulated"), /disabled/);
  assert.doesNotMatch(radio(simulated.html, "image"), /disabled/);
  assert.match(radio(simulated.html, "simulated"), /checked/);
  assert.match(simulated.text, /Ratel builds it from the code and the traces\./);
  assert.doesNotMatch(simulated.text, /Ratel Cloud/);
  assert.doesNotMatch(simulated.text, /Set up your CI|RATEL_API_KEY|workflow/);

  const image = step(true, "image");
  assert.match(radio(image.html, "image"), /checked/);
  assert.match(image.text, /Set up your CI/);
  assert.match(image.text, /Add RATEL_API_KEY to GitHub Actions/);
  assert.match(image.text, /Open a pull request with the workflow/);
});
