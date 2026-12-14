import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AuthCard } from "@/app/login/AuthCard";
import { AuthForm } from "@/app/login/AuthForm";
import { getConfig } from "@/config";
import { OSS_EDITION } from "@/lib/composition";
import { composition } from "@/lib/composition/ports";
import { launchDemoAction } from "./actions";

// No Referer: the token is in this page's address.
export const metadata: Metadata = {
  title: "Open the Ratel demo",
  robots: { index: false },
  referrer: "no-referrer",
};
// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * Where a demo launch link lands (ADR-0027, "Demo launch link"). Opening the page uses nothing: the
 * button does, so a browser that loads the address ahead of time does not use the link up.
 */
export default async function DemoPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  if (composition.edition !== OSS_EDITION) notFound();
  const { token } = await searchParams;
  if (getConfig().login.demoLaunch !== true || !token) {
    return (
      <AuthCard eyebrow="Ratel demo" title="This link does not open the demo">
        <p className="text-sm text-fg-muted">
          {token
            ? "Demo links are off on this install."
            : "The link has no token. Copy the whole link that the installer printed."}{" "}
          <a className="underline" href="/login">
            Sign in
          </a>{" "}
          instead.
        </p>
      </AuthCard>
    );
  }
  return (
    <AuthCard eyebrow="Ratel demo" title="Open the Site Copilot demo">
      <p className="mb-6 text-sm text-fg-muted">
        Explore a sample agent with 30 days of traffic, then take the tour. No password: this link
        works once.
      </p>
      <AuthForm action={launchDemoAction} hidden={{ token }} fields={[]} submit="Open the demo" />
    </AuthCard>
  );
}
