import { navigation } from "next/cache";
import { Suspense } from "react";
import { composition } from "@/lib/composition";

/** The edition's own sections of Settings > General, if it has any. */
export async function EditionGeneralSettings({ projectId }: { projectId: string }) {
  const ui = await composition.ui?.();
  const Sections = ui?.ProjectGeneralSettings;
  return Sections ? <Sections projectId={projectId} /> : null;
}

/**
 * The same, once the reader navigates (`clientCache`): a prefetch of Settings > General stays the
 * core's reads, and an edition's sections load with the page. Nothing without an edition.
 */
export function EditionGeneralSettingsOnNavigation({ projectId }: { projectId: string }) {
  if (!composition.ui) return null;
  return (
    <Suspense fallback={null}>
      <Deferred projectId={projectId} />
    </Suspense>
  );
}

async function Deferred({ projectId }: { projectId: string }) {
  await navigation();
  return <EditionGeneralSettings projectId={projectId} />;
}
