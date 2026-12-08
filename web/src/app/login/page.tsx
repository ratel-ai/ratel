import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { accountsDb, accountsDbConfigured } from "@/lib/adapters/oss/accounts/db";
import { safeNext } from "@/lib/adapters/oss/accounts/routes";
import { countAccounts } from "@/lib/adapters/oss/accounts/store";
import { OSS_EDITION } from "@/lib/composition";
import { composition } from "@/lib/composition/ports";
import { getSessionContext } from "@/lib/platform/session";
import { AuthCard } from "./AuthCard";
import { AuthForm } from "./AuthForm";
import { signInAction } from "./actions";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

/** The open-source console's sign-in (ADR-0021). Cloud signs in elsewhere, so it is 404 there. */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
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
  const { next } = await searchParams;
  if (await getSessionContext()) redirect(safeNext(next));
  return (
    <AuthCard eyebrow="Ratel" title="Sign in">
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
    </AuthCard>
  );
}
