"use client";

import { Button } from "@ratel/design-system/button";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Callout } from "@ratel/design-system/states";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { useStaleBuildRecovery } from "@/components/console/stale-build-recovery";
import { STALE_BUILD_MESSAGE } from "@/lib/console/stale-build";
import { captureClientException } from "@/lib/platform/track-client";

/**
 * The error boundary of Explore: a failure of the page shows in the console, with the project's
 * navigation kept and a retry that reads the page again. A tab from an older deploy reloads once
 * (`useStaleBuildRecovery`), as in the app boundary.
 */
export default function ExploreError({ error, retry }: { error: unknown; retry: () => void }) {
  const pathname = usePathname();
  const staleBuild = useStaleBuildRecovery(error);
  const digest = error instanceof Error ? (error as Error & { digest?: string }).digest : undefined;

  useEffect(() => {
    if (staleBuild) return;
    captureClientException(error, { digest: digest ?? null, pathname, boundary: "explore" });
  }, [staleBuild, error, digest, pathname]);

  return (
    <Page>
      <PageHeader title="Explore" />
      <PageBody>
        {staleBuild ? (
          <Callout
            action={
              <Button variant="secondary" data-reload-page onClick={() => window.location.reload()}>
                Reload
              </Button>
            }
          >
            {STALE_BUILD_MESSAGE}
          </Callout>
        ) : (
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
        )}
      </PageBody>
    </Page>
  );
}
