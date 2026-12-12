import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AuthCard } from "@/app/login/AuthCard";
import { AuthForm } from "@/app/login/AuthForm";
import { setupAction } from "@/app/login/actions";
import { accountsDb, accountsDbConfigured } from "@/lib/adapters/oss/accounts/db";
import { MIN_PASSWORD_LENGTH } from "@/lib/adapters/oss/accounts/password";
import { countAccounts } from "@/lib/adapters/oss/accounts/store";
import { OSS_EDITION } from "@/lib/composition";
import { composition } from "@/lib/composition/ports";

export const metadata: Metadata = { title: "Set up Ratel" };
// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * Makes the first admin of an open-source install (ADR-0027), with the one-time token the server
 * prints to its log at boot. Once an account exists it only points to the sign-in.
 */
export default async function SetupPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  if (composition.edition !== OSS_EDITION) notFound();
  if (!accountsDbConfigured()) redirect("/login");
  if ((await countAccounts(accountsDb())) > 0) redirect("/login");
  const { token } = await searchParams;
  return (
    <AuthCard eyebrow="Set up Ratel" title="Make the first admin">
      <p className="mb-5 text-sm text-fg-muted">
        The setup token is in the server log, on the line that starts with{" "}
        <code>Login: this install has no admin yet</code>. Run{" "}
        <code>docker compose logs web | grep setup</code> to find it.
      </p>
      <AuthForm
        action={setupAction}
        submit="Make the admin and sign in"
        fields={[
          { name: "token", label: "Setup token", defaultValue: token, autoComplete: "off" },
          { name: "name", label: "Your name", autoComplete: "name" },
          { name: "email", label: "Email", type: "email", autoComplete: "username" },
          {
            name: "password",
            label: "Password",
            type: "password",
            autoComplete: "new-password",
            description: `At least ${MIN_PASSWORD_LENGTH} characters.`,
          },
          {
            name: "confirm",
            label: "Password again",
            type: "password",
            autoComplete: "new-password",
          },
        ]}
      />
    </AuthCard>
  );
}
