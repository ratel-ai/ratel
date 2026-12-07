"use client";

import { Button } from "@ratel/design-system/button";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Callout } from "@ratel/design-system/states";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { captureClientException } from "@/lib/platform/track-client";

/**
 * The error boundary of Explore: a failure of the page shows in the console, with the project's
 * navigation kept and a retry that reads the page again. A chunk that no longer exists after a
 * deploy goes to the app boundary, which owns that case.
 */
export default function ExploreError({ error, retry }: { error: unknown; retry: () => void }) {
  const pathname = usePathname();
  const chunk = isChunkLoadError(error);
  const digest = error instanceof Error ? (error as Error & { digest?: string }).digest : undefined;

  useEffect(() => {
    if (chunk) return;
    captureClientException(error, { digest: digest ?? null, pathname, boundary: "explore" });
  }, [chunk, error, digest, pathname]);

  if (chunk) throw error;

  return (
    <Page>
      <PageHeader title="Explore" />
      <PageBody>
        <Callout
          tone="danger"
          title="Explore could not load"
          action={
            <Button variant="secondary" onClick={() => retry()}>
              Try again
            </Button>
          }
        >
          A temporary failure stopped this page. Try again: your filters and panels stay in the
          address.
          {digest ? (
            <span className="mt-2 block font-mono text-xs text-warm-muted">
              Reference: {digest}
            </span>
          ) : null}
        </Callout>
      </PageBody>
    </Page>
  );
}

function isChunkLoadError(error: unknown): boolean {
  return error instanceof Error && error.name === "ChunkLoadError";
}
