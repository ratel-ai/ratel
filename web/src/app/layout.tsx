import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata } from "next";
import { Fragment, type ReactNode } from "react";
import { StaleBuildRecovery } from "@/components/console/stale-build-recovery";
import { composition } from "@/lib/composition";
import { getThemeChoice } from "@/lib/console/theme/server";
import { htmlThemeAttributes, THEME_SCRIPT } from "@/lib/console/theme/theme";
import { APP_NAME, appConfigScript, BASE_URL } from "@/lib/platform/app-config";
import { defaultLinkPreview, siteMetadata } from "@/lib/platform/site-metadata";
import "./globals.css";

/**
 * Read per request: the edition's link preview (its canonical origin and card words), else this
 * deployment's name and origin.
 */
export async function generateMetadata(): Promise<Metadata> {
  const preview =
    (await composition.ui?.())?.linkPreview?.() ?? defaultLinkPreview(APP_NAME, BASE_URL);
  return siteMetadata(APP_NAME, preview);
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [ui, theme] = await Promise.all([composition.ui?.(), getThemeChoice()]);
  const Provider = ui?.RootProvider ?? Fragment;
  return (
    // The theme script may change data-theme before hydration (System): the warning is expected.
    <html
      lang="en"
      className={`${GeistSans.variable} ${GeistMono.variable}`}
      {...htmlThemeAttributes(theme)}
      suppressHydrationWarning
    >
      <head>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: our own config, escaped by appConfigScript */}
        <script dangerouslySetInnerHTML={{ __html: appConfigScript() }} />
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a constant, before paint so System never flashes dark */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="m-0 bg-app font-sans text-fg antialiased">
        <StaleBuildRecovery />
        <Provider>{children}</Provider>
      </body>
    </html>
  );
}
