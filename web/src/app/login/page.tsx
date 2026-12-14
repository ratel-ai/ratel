import { buttonVariants } from "@ratel/design-system/button-variants";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getConfig } from "@/config";
import { accountsDb, accountsDbConfigured } from "@/lib/adapters/oss/accounts/db";
import { demoOpen } from "@/lib/adapters/oss/accounts/demo-state";
import { oidcSettings } from "@/lib/adapters/oss/accounts/oidc";
import { safeNext } from "@/lib/adapters/oss/accounts/routes";
import { countAccounts } from "@/lib/adapters/oss/accounts/store";
import { OSS_EDITION } from "@/lib/composition";
import { composition } from "@/lib/composition/ports";
import { getSessionContext } from "@/lib/platform/session";
import { AuthCard } from "./AuthCard";
import { AuthForm } from "./AuthForm";
import { signInAction } from "./actions";

export const metadata: Metadata = { title: "Sign in" };
// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/** The words for each `?error=` the OIDC callback sends back; any other value shows nothing. */
const OIDC_ERRORS: Record<string, string> = {
  oidc: "The sign-in with the identity provider failed. Try again.",
  "oidc-not-allowed": "This email address may not sign in here. Ask an admin to allow it.",
  "oidc-no-admin": "This install has no admin yet. Set it up first, with the link in the log.",
};

/** The open-source console's sign-in (ADR-0027). Cloud signs in elsewhere, so it is 404 there. */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  if (composition.edition !== OSS_EDITION) notFound();
  if (!accountsDbConfigured()) {
    return (
      <AuthCard eyebrow="Ratel" title="Sign in">
        <p className="text-sm text-fg-muted">
          The database is not configured. Set <code>DATABASE_URL</code> and restart.
        </p>
      </AuthCard>
    );
  }
  if ((await countAccounts(accountsDb())) === 0) redirect("/setup");
  const { next, error } = await searchParams;
  if (await getSessionContext()) redirect(safeNext(next));
  const config = getConfig();
  const provider = oidcSettings(config) ? config.login.oidc.name || "your identity provider" : null;
  const oidcError = error ? OIDC_ERRORS[error] : undefined;
  // The hint only while a demo link would open: links on, and every project a demo.
  const demoHint = await demoOpen(accountsDb(), config.login.demoLaunch === true);
  return (
    <AuthCard eyebrow="Ratel" title="Sign in">
      {oidcError ? (
        <p role="alert" className="mb-4 text-sm text-danger">
          {oidcError}
        </p>
      ) : null}
      {provider ? (
        <>
          <a
            href={`/login/oidc?next=${encodeURIComponent(safeNext(next))}`}
            className={buttonVariants({ className: "w-full" })}
          >
            Sign in with {provider}
          </a>
          <p className="my-4 text-center text-xs text-fg-muted">or with your email and password</p>
        </>
      ) : null}
      <AuthForm
        action={signInAction}
        hidden={{ next: safeNext(next) }}
        submit="Sign in"
        fields={[
          { name: "email", label: "Email", type: "email", autoComplete: "username" },
          {
            name: "password",
            label: "Password",
            type: "password",
            autoComplete: "current-password",
          },
        ]}
      />
      {demoHint ? (
        <aside className="mt-6 rounded-xl border border-line bg-canvas px-4 py-3 text-sm text-fg-muted">
          <p className="font-medium text-fg">Here for the demo?</p>
          <p className="mt-1">
            Open the demo link that the installer printed: it needs no password. For a new link, run{" "}
            <code>sh scripts/demo-link.sh</code> in the install directory.
          </p>
        </aside>
      ) : null}
    </AuthCard>
  );
}
