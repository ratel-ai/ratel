"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getConfig } from "@/config";
import { secureCookies, sessionCookie } from "@/lib/adapters/oss/accounts/cookie";
import { accountsDb, accountsDbConfigured } from "@/lib/adapters/oss/accounts/db";
import { safeNext } from "@/lib/adapters/oss/accounts/routes";
import {
  checkPassword,
  createSession,
  normalizeEmail,
  setupFirstAdmin,
} from "@/lib/adapters/oss/accounts/store";
import { OSS_EDITION } from "@/lib/composition";
import { composition } from "@/lib/composition/ports";
import { createTokenBucketRateLimiter } from "@/lib/platform/rate-limit";

export type AuthFormState = { error: string | null };

// Ten tries a minute for one email, and for one address: enough for a typo, too few to guess.
const attempts = createTokenBucketRateLimiter({ limitPerMinute: 10, burst: 10 });

const NO_DATABASE = "The database is not configured: set DATABASE_URL and restart.";

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

async function startSession(accountId: string) {
  const { token, expiresAt } = await createSession(accountsDb(), accountId);
  (await cookies()).set(sessionCookie(token, expiresAt, secureCookies(getConfig())));
}

/** Only the open-source edition signs in here; Cloud has its own sign-in. */
function openSourceOnly(): AuthFormState | null {
  return composition.edition === OSS_EDITION ? null : { error: "This page is not used here." };
}

export async function signInAction(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const refused = openSourceOnly();
  if (refused) return refused;
  if (!accountsDbConfigured()) return { error: NO_DATABASE };
  const email = normalizeEmail(field(form, "email"));
  const address = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "direct";
  for (const key of [`email:${email}`, `ip:${address}`]) {
    const decision = attempts.consume(key);
    if (!decision.allowed) {
      return { error: `Too many tries. Wait ${decision.retryAfterSeconds} seconds.` };
    }
  }
  const account = await checkPassword(accountsDb(), email, field(form, "password"));
  if (!account) return { error: "The email or the password is wrong." };
  await startSession(account.id);
  redirect(safeNext(field(form, "next")));
}

export async function setupAction(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const refused = openSourceOnly();
  if (refused) return refused;
  if (!accountsDbConfigured()) return { error: NO_DATABASE };
  const password = field(form, "password");
  if (password !== field(form, "confirm")) return { error: "The two passwords differ." };
  const result = await setupFirstAdmin(accountsDb(), {
    token: field(form, "token"),
    email: field(form, "email"),
    name: field(form, "name"),
    password,
  });
  if (!result.ok) return { error: result.message };
  await startSession(result.account.id);
  redirect("/");
}
