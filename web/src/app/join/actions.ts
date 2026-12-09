"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/app/login/actions";
import { getConfig } from "@/config";
import { secureCookies, sessionCookie } from "@/lib/adapters/oss/accounts/cookie";
import { accountsDb, accountsDbConfigured } from "@/lib/adapters/oss/accounts/db";
import { acceptInvite } from "@/lib/adapters/oss/accounts/members";
import { createSession } from "@/lib/adapters/oss/accounts/store";
import { OSS_EDITION } from "@/lib/composition";
import { composition } from "@/lib/composition/ports";

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

/**
 * A new person joins the open-source install with an invite link (ADR-0023): their account, with
 * the invite's role, and a session. The link works once.
 */
export async function joinAction(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  if (composition.edition !== OSS_EDITION) return { error: "This page is not used here." };
  if (!accountsDbConfigured()) return { error: "The database is not configured." };
  const password = field(form, "password");
  if (password !== field(form, "confirm")) return { error: "The two passwords differ." };
  const result = await acceptInvite(accountsDb(), {
    token: field(form, "token"),
    name: field(form, "name"),
    email: field(form, "email"),
    password,
  });
  if (!result.ok) return { error: result.message };
  const { token, expiresAt } = await createSession(accountsDb(), result.account.id);
  (await cookies()).set(sessionCookie(token, expiresAt, secureCookies(getConfig())));
  redirect("/");
}
