"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/app/login/actions";
import { getConfig } from "@/config";
import { secureCookies, sessionCookie } from "@/lib/adapters/oss/accounts/cookie";
import { accountsDb, accountsDbConfigured } from "@/lib/adapters/oss/accounts/db";
import { DEMO_VISITOR_EXTERNAL_ID, launchDemo } from "@/lib/adapters/oss/accounts/demo";
import { OSS_EDITION } from "@/lib/composition";
import { composition } from "@/lib/composition/ports";
import { projectRoot } from "@/lib/console/navigation";
import { getSessionContext } from "@/lib/platform/session";

/**
 * Opens the demo with a one-time demo launch link (ADR-0027, "Demo launch link"): the demo
 * visitor's session, then the demo project, where the tour starts. A person who is signed in
 * already keeps their own session, and the link stays unused.
 */
export async function launchDemoAction(
  _prev: AuthFormState,
  form: FormData,
): Promise<AuthFormState> {
  if (composition.edition !== OSS_EDITION) return { error: "This page is not used here." };
  if (!accountsDbConfigured()) return { error: "The database is not configured." };
  const signedIn = await getSessionContext();
  if (signedIn && signedIn.user.externalId !== DEMO_VISITOR_EXTERNAL_ID) redirect("/");
  const token = form.get("token");
  const config = getConfig();
  const launch = await launchDemo(accountsDb(), {
    token: typeof token === "string" ? token : "",
    enabled: config.login.demoLaunch === true,
  });
  if (!launch.ok) return { error: launch.message };
  (await cookies()).set(sessionCookie(launch.session, launch.expiresAt, secureCookies(config)));
  redirect(projectRoot(launch.projectId));
}
