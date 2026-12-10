import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LegacyCreateProjectForm } from "@/app/onboarding/LegacyCreateProjectForm";
import { LegacyCaptureConsentPanel } from "@/components/console/onboarding/LegacyCaptureConsentPanel";
import { resolveConfig } from "@/config";
import { LEGACY_CAPTURE_TOGGLE_LABEL } from "@/lib/console/onboarding/capture-consent";
import { onboardingFlowEnabled } from "@/lib/console/onboarding/flow/gate";
import { legacyOnboardingKeyNote } from "@/lib/console/onboarding/key-note";

/**
 * The "is ready" step behind `onboardingFlow`: on, the step of #498 (`CreateProjectForm`, the
 * Agent / Human control); off, the step as it was before (`LegacyCreateProjectForm`).
 */

const ORG = { organizationId: "org-a", actor: "user_1" };

const page = readFileSync(
  fileURLToPath(new URL("../../../app/onboarding/page.tsx", import.meta.url)),
  "utf8",
);

test("the switch is off by default and FF_ONBOARDING_FLOW turns it on", async () => {
  assert.equal(await onboardingFlowEnabled(ORG, { config: resolveConfig() }), false);
  const config = resolveConfig({ env: { FF_ONBOARDING_FLOW: "1" } });
  assert.equal(await onboardingFlowEnabled(ORG, { config }), true);
});

test("with the edition's port, the switch is decided per organization", async () => {
  const asked: unknown[] = [];
  const deps = {
    config: resolveConfig(),
    edition: "Ratel",
    port: {
      enabled: async (_flag: string, subject: { organizationId?: string }) => {
        asked.push(subject);
        return subject.organizationId === "org-a";
      },
    },
  };
  assert.equal(await onboardingFlowEnabled(ORG, deps), true);
  assert.equal(await onboardingFlowEnabled({ ...ORG, organizationId: "org-b" }, deps), false);
  assert.deepEqual(asked[0], ORG, "the organization and the person are the subject");
});

test("the page reads the switch for the organization and the person, server side", () => {
  assert.match(
    page,
    /onboardingFlowEnabled\(\{\s*organizationId: organization\.id,\s*actor: ctx\.user\.externalId,?\s*\}\)/,
  );
  // Nothing else on the page reads the flag.
  assert.doesNotMatch(page, /getConfig\(\)\.flags|featureFlags/);
});

test("switch on renders the new step, switch off the form and backdrop from before", () => {
  const on = page.slice(page.indexOf("readyStep ?"), page.indexOf(") : ("));
  const off = page.slice(page.indexOf(") : ("));
  assert.match(on, /<CreateProjectForm\b/);
  assert.match(off, /<LegacyCreateProjectForm\b/);
  assert.match(off, /keyIssuedCameo=\{\s*<CelebrationBadger/);
  assert.match(off, /keyIssuedEmblem=/);
  assert.match(page, /readyStep \? OnboardingBackground : LegacyOnboardingBackground/);
  // Without a session there is no organization to ask about: the step from before.
  assert.match(page, /let readyStep = false;/);
});

test("the legacy form names the project as before", () => {
  const html = renderToStaticMarkup(
    createElement(LegacyCreateProjectForm, { ingestUrl: "https://ratel.example/api/v1/traces" }),
  );
  assert.match(html, /Set up your first project/);
  assert.match(html, /Create project &amp; get API key/);
  // The naming step's card from before: the forest surface, not the new raised one.
  assert.match(html, /bg-forest-600\/30/);
});

test("the legacy reveal keeps its words from before", () => {
  assert.equal(
    legacyOnboardingKeyNote(false),
    "Treat this API key like a password. Copy it now; it is not shown again.",
  );
  assert.equal(
    legacyOnboardingKeyNote(true),
    "Treat this API key like a password. Copy it now or reveal it later in Project settings.",
  );
  const panel = renderToStaticMarkup(
    createElement(LegacyCaptureConsentPanel, {
      captureContent: false,
      onCaptureContentChange: () => {},
    }),
  );
  assert.ok(panel.includes(LEGACY_CAPTURE_TOGGLE_LABEL));
  assert.equal(LEGACY_CAPTURE_TOGGLE_LABEL, "Include content capture in my snippet");
});
