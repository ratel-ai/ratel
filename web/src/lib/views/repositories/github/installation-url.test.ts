import assert from "node:assert/strict";
import { test } from "node:test";
import { installationSettingsUrl } from "./installation-url";

test("an organization's installation opens the organization's settings page", () => {
  assert.equal(
    installationSettingsUrl({
      account: "beluga-labs",
      accountType: "Organization",
      installationId: 191340113,
    }),
    "https://github.com/organizations/beluga-labs/settings/installations/191340113",
  );
});

test("a personal account's installation opens the person's settings page", () => {
  assert.equal(
    installationSettingsUrl({ account: "ana", accountType: "User", installationId: 77 }),
    "https://github.com/settings/installations/77",
  );
});

test("an installation of unknown type keeps the personal settings page", () => {
  assert.equal(
    installationSettingsUrl({ account: "ana", accountType: null, installationId: 77 }),
    "https://github.com/settings/installations/77",
  );
});

test("the account login is escaped in the path", () => {
  assert.equal(
    installationSettingsUrl({ account: "a/b?c", accountType: "Organization", installationId: 1 }),
    "https://github.com/organizations/a%2Fb%3Fc/settings/installations/1",
  );
});
