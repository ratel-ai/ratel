import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { resetConfigForTests } from "@/config";
import { composition } from "@/lib/composition";
import OnboardingPage from "./page";

const resolveSession = composition.session.resolveSession;
const databaseUrl = process.env.DATABASE_URL;

afterEach(() => {
  composition.session.resolveSession = resolveSession;
  if (databaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = databaseUrl;
  resetConfigForTests();
});

const ORG = { id: "org-1", name: "Acme", slug: "acme" };
const SESSION = {
  user: { id: "u-1", externalId: "user_1", name: "Ada", email: "ada@example.com" },
  organization: ORG,
  role: "admin" as const,
  memberships: [{ organization: ORG, role: "admin" as const }],
} as unknown as Awaited<ReturnType<typeof resolveSession>>;

const open = () => OnboardingPage({ searchParams: Promise.resolve({}) });

/** Next's redirect throws; its digest names the target. */
const redirectsTo = (target: string) => (err: { digest?: string }) =>
  String(err.digest).startsWith("NEXT_REDIRECT") && String(err.digest).split(";")[2] === target;

test("without a database, /onboarding sends the reader to the console entry, which says why", async () => {
  delete process.env.DATABASE_URL;
  resetConfigForTests();
  // A session that resolves: only the missing database can send the reader away.
  composition.session.resolveSession = async () => SESSION;
  await assert.rejects(open(), redirectsTo("/"));
});

test("without a session, /onboarding sends the reader to the console entry, not to a form", async () => {
  process.env.DATABASE_URL = "postgres://ratel:ratel@127.0.0.1:1/ratel";
  resetConfigForTests();
  composition.session.resolveSession = async () => null;
  await assert.rejects(open(), redirectsTo("/"));
});
