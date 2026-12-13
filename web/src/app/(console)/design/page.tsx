import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { type ReactNode, Suspense } from "react";
import { getConfig } from "@/config";
import { ChromeGallery } from "./chrome";
import { ControlsGallery } from "./controls";
import { galleryEnabled } from "./gate";
import { NumbersGallery } from "./numbers";
import { OverlaysGallery } from "./overlays";
import { TablesGallery } from "./tables";
import { ThemeToggle } from "./theme-toggle";

const TITLE = "Design system";
const DESCRIPTION = "Each shared component in its states. Development only.";

/**
 * `/design`: the gallery of the design-system components, for proof and review (README.md). Only a
 * development server, or `RATEL_EXPERIMENTAL_FEATURES=1`, serves it; no nav links to it.
 */
export default function DesignGalleryPage() {
  if (
    !galleryEnabled({
      nodeEnv: process.env.NODE_ENV,
      experimentalFeatures: getConfig().experimentalFeatures,
    })
  )
    notFound();
  return (
    <Suspense fallback={<GalleryShell />}>
      <GalleryShell>
        <RequestTime />
        <ControlsGallery />
        <TablesGallery />
        <NumbersGallery />
        <OverlaysGallery />
        <ChromeGallery />
      </GalleryShell>
    </Suspense>
  );
}

/**
 * The gallery reads nothing, but the root layout's metadata waits for a request
 * (`connection()`): without one request-time read in the page's Suspense, Next reports the route's
 * metadata as blocking a static page.
 */
async function RequestTime() {
  await connection();
  return null;
}

function GalleryShell({ children }: { children?: ReactNode }) {
  return (
    <Page>
      <PageHeader
        title={TITLE}
        description={DESCRIPTION}
        actions={children ? <ThemeToggle /> : null}
      />
      <PageBody wide>{children}</PageBody>
    </Page>
  );
}
