import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { notFound } from "next/navigation";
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
        <ControlsGallery />
        <TablesGallery />
        <NumbersGallery />
        <OverlaysGallery />
        <ChromeGallery />
      </GalleryShell>
    </Suspense>
  );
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
