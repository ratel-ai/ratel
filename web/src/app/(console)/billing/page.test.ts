import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { composition } from "@/lib/composition";
import LegacyBillingPage from "./page";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/** A stub component for an edition slot: it renders nothing. */
const Nothing = () => null;
const editionUi = composition.ui;
const databaseUrl = process.env.DATABASE_URL;

beforeEach(() => {
  delete process.env.DATABASE_URL;
});

afterEach(() => {
  composition.ui = editionUi;
  if (databaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = databaseUrl;
});

test("the old /billing address is a 404 without the edition's billing page", async () => {
  composition.ui = undefined;
  await assert.rejects(
    LegacyBillingPage({ searchParams: Promise.resolve({}) }),
    (err: { digest?: string }) => String(err.digest).includes("404"),
  );
});

test("with the edition's page but no organization to land in, it is still a 404", async () => {
  composition.ui = async () => ({
    RootProvider: Nothing,
    AccountMenuItems: Nothing,
    OrganizationBillingPage: Nothing,
  });
  await assert.rejects(
    LegacyBillingPage({ searchParams: Promise.resolve({}) }),
    (err: { digest?: string }) => String(err.digest).includes("404"),
  );
});
