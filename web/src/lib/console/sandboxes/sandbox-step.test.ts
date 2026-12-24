import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import {
  SandboxStep,
  type WizardSandboxAgent,
} from "@/components/console/sandboxes/create/SandboxStep";
import { renderWithRouter } from "../settings/test-support";
import { type SandboxChoice, wizardTrail } from "./create-wizard";
import { simulatedOptionLine } from "./entry-words";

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
  over: Partial<WizardSandboxAgent> = { proposedImageSource: "ci" },
): { html: string; text: string } {
  const choices = { goal: "sandbox" as const, repo: 7, agent: AGENT, path, since: null };
  const html = renderWithRouter(
    createElement(SandboxStep, {
      projectId: "p1",
      trail: wizardTrail("p1", "sandbox", choices),
      choices,
      agent: {
        id: AGENT,
        name: "support",
        dockerfilePath: "Dockerfile",
        configPath: "ratel.yaml",
        proposedPath: "simulated",
        setupPrompt: null,
        ...over,
      },
      repository: {
        repositoryId: 7,
        fullName: "acme/agents",
        defaultBranch: "ratel-sandbox",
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

const BUILDS_LINE =
  /Builds ratel-sandbox ?, the repository(?:'|&#x27;)s default branch\. Pushes to it that change the folder of an agent Ratel builds start its build\./;

test("a sandbox that Ratel builds names the branch and what starts a build", () => {
  // Simulated: Ratel builds it.
  assert.match(step(true, "simulated").text, BUILDS_LINE);
  // Your image, Build on Ratel: Ratel builds the Dockerfile.
  const ratelBuild = step(false, null, false, {
    dockerfilePath: "Dockerfile",
    proposedImageSource: "ratel_build",
  });
  assert.match(ratelBuild.text, BUILDS_LINE);
});

test("an image that the customer's CI builds promises no build from the branch", () => {
  // Your image, Build in your CI: Ratel builds nothing.
  const { text } = step(false, null);
  assert.match(text, /Set up your CI/);
  assert.doesNotMatch(text, /Builds ratel-sandbox/);
  assert.doesNotMatch(text, /Pushes to it/);
});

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
  assert.doesNotMatch(simulatedOptionLine(false, false, true), /Part of Ratel Cloud/);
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

test("an agent with a Dockerfile offers Build on Ratel, selected first, and Build in your CI; Build on Ratel shows no CI block", () => {
  const { html, text } = step(false, "image", false, {
    dockerfilePath: "agents/support/Dockerfile",
  });
  assert.match(text, /Build on Ratel/);
  assert.match(text, /Ratel builds agents\/support\/Dockerfile at each commit\. No CI setup\./);
  assert.match(text, /Build in your CI/);
  const ratel = html.match(/<input[^>]*value="ratel_build"[^>]*>/)?.[0] ?? "";
  assert.match(ratel, /checked/);
  assert.doesNotMatch(text, /RATEL_API_KEY|Open a pull request with the workflow/);
  assert.match(text, /Build the image/);
});

test("Build in your CI keeps the CI block; an agent with no Dockerfile has no image source choice", () => {
  const ci = step(false, "image", false, {
    dockerfilePath: "Dockerfile",
    proposedImageSource: "ci",
  });
  assert.match(ci.text, /Add RATEL_API_KEY to GitHub Actions/);
  const none = step(false, "image", false, { dockerfilePath: null });
  assert.doesNotMatch(none.text, /Build on Ratel|Build in your CI/);
  assert.match(none.text, /Set up your CI/);
});

test("an agent with no ratel.yaml says before the build that it cannot start, with the next step", () => {
  const unprepared = { configPath: null, setupPrompt: "Set up the agent in web." };
  const { text } = step(false, "image", false, unprepared);
  assert.match(text, /Ratel cannot start this agent yet/);
  assert.match(text, /no ratel\.yaml/);
  assert.match(text, /Dockerfile probably starts your app and not the agent/);
  assert.match(text, /Set up the agent in web\./);
  assert.match(text, /Build it anyway/);
  assert.doesNotMatch(text, /Build the image/);
  // A builder makes the entry itself.
  assert.doesNotMatch(step(true, "simulated", false, unprepared).text, /cannot start this agent/);
  assert.doesNotMatch(step(false, "image").text, /cannot start this agent/);
});
