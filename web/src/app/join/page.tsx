import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AuthCard } from "@/app/login/AuthCard";
import { AuthForm } from "@/app/login/AuthForm";
import { accountsDb, accountsDbConfigured } from "@/lib/adapters/oss/accounts/db";
import { inviteValid } from "@/lib/adapters/oss/accounts/members";
import { MIN_PASSWORD_LENGTH } from "@/lib/adapters/oss/accounts/password";
import { OSS_EDITION } from "@/lib/composition";
import { composition } from "@/lib/composition/ports";
import { joinAction } from "./actions";

export const metadata: Metadata = { title: "Join Ratel" };
// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/** Where an invite link lands (ADR-0027): the new person chooses their name, email and password. */
export default async function JoinPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  if (composition.edition !== OSS_EDITION) notFound();
  if (!accountsDbConfigured()) redirect("/login");
  const { token } = await searchParams;
  const role = token ? await inviteValid(accountsDb(), token) : null;
  if (!token || !role) {
    return (
      <AuthCard eyebrow="Ratel" title="This link does not work">
        <p className="text-sm text-fg-muted">
          It is used or expired. Ask an admin for a new invite link, or{" "}
          <a className="underline" href="/login">
            sign in
          </a>
          .
        </p>
      </AuthCard>
    );
  }
  return (
    <AuthCard
      eyebrow="Join Ratel"
      title={`You are invited as ${role === "admin" ? "an admin" : "a member"}`}
    >
      <AuthForm
        action={joinAction}
        hidden={{ token }}
        submit="Join and sign in"
        fields={[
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
