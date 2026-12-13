import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { Fragment, type ReactNode } from "react";
import { CardPreviewSeam } from "@/components/console/agent/card-preview-seam";
import { StaleBuildRecovery } from "@/components/console/stale-build-recovery";
import { composition } from "@/lib/composition";
import { railAttributes } from "@/lib/console/sidebar-cookie";
import { getThemeChoice } from "@/lib/console/theme/server";
import { htmlThemeAttributes, THEME_SCRIPT } from "@/lib/console/theme/theme";
import { APP_NAME, appConfigScript, BASE_URL } from "@/lib/platform/app-config";
import { defaultLinkPreview, siteMetadata } from "@/lib/platform/site-metadata";
import "./globals.css";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/** The pixel face's public path; globals.css declares the same one. */
const PIXEL_FONT = "/fonts/geist-pixel-square.woff2";

/**
 * Read per request: the edition's link preview (its canonical origin and card words), else this
 * deployment's name and origin. The origin is runtime config, so this waits for a request.
 */
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const preview =
    (await composition.ui?.())?.linkPreview?.() ?? defaultLinkPreview(APP_NAME, BASE_URL);
  return siteMetadata(APP_NAME, preview);
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The theme is the reader's cookie: a request read, like everything in `RequestRoot`. So is the
  // rail's width, which the console's skeleton draws before the shell can read it.
  const [theme, cookieStore] = await Promise.all([getThemeChoice(), cookies()]);
  return (
    // The theme script may change data-theme before hydration (System): the warning is expected.
    <html
      lang="en"
      className={`${GeistSans.variable} ${GeistMono.variable}`}
      {...htmlThemeAttributes(theme)}
      {...railAttributes(cookieStore)}
      suppressHydrationWarning
    >
      <head>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a constant, before paint so System never flashes dark */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        {/* The pixel face of key numbers (globals.css: `font-display: optional`), there for the first paint. */}
        <link rel="preload" href={PIXEL_FONT} as="font" type="font/woff2" crossOrigin="anonymous" />
      </head>
      <body className="m-0 bg-app font-sans text-fg antialiased">
        <StaleBuildRecovery />
        <CardPreviewSeam />
        <RequestRoot>{children}</RequestRoot>
      </body>
    </html>
  );
}

/**
 * What the root reads per request: the server's config for the browser and the edition's provider.
 * A self-hoster configures the running image, so neither may be prerendered at build: this waits
 * for a request. The script comes first, so it runs before anything after it hydrates and reads
 * `window.__RATEL_APP_CONFIG__`. Without an edition (the open-source one) the script is still
 * written, around no provider.
 *
 * Not in a `<Suspense>`: the root opts out of instant validation (`instant = false`) and blocks
 * here, so the static shell stops at `<body>`. Under Cache Components that shell is sent before any
 * request-time read, so a page's `notFound()` answers HTTP 200 with the not-found page and a
 * `noindex` robots tag, and its `redirect()` answers 200 and redirects in the browser. That is the
 * accepted behaviour (docs/adr/0023-streamed-not-found.md; Next's docs, 03-file-conventions/loading.md,
 * "Status codes"), pinned by streamed-status.test.ts. Only a proxy could answer 404 or 307, and there is none.
 */
async function RequestRoot({ children }: { children: ReactNode }) {
  await connection();
  const ui = await composition.ui?.();
  const Provider = ui?.RootProvider ?? Fragment;
  return (
    <>
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: our own config, escaped by appConfigScript */}
      <script dangerouslySetInnerHTML={{ __html: appConfigScript() }} />
      <Provider>{children}</Provider>
    </>
  );
}
