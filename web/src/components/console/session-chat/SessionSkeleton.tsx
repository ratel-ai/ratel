import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";

/** A session's crumb: it is opened from the Sessions tab of Traces (RC-472), and goes back there. */
export const SESSION_CRUMB = "Sessions";

/**
 * A session while it loads, in the shape it opens in (the chat view): the page's header, then the
 * chat's frame with its play track at the bottom. The crumb is fixed words; the title (the first
 * ask), the session id, the count to check and the other view's link wait on the session, so each
 * holds its place.
 */
export function SessionSkeleton() {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading the session…
      </span>
      <PageHeader
        crumbs={[{ label: SESSION_CRUMB }]}
        title={<TextPlaceholder className="w-72" />}
        description={
          <>
            Session <TextPlaceholder className="w-48" />
          </>
        }
        actions={
          <>
            <span className="text-ui">
              <TextPlaceholder className="w-20" />
            </span>
            <Skeleton className="h-7 w-20" />
          </>
        }
      />
      <PageBody wide>
        <div
          aria-hidden
          className="flex h-[min(52rem,calc(100dvh-10rem))] min-h-[32rem] flex-col overflow-hidden rounded-xl border border-line bg-app"
        >
          <div className="min-h-0 flex-1 px-6 py-6">
            <div className="mx-auto flex max-w-3xl flex-col gap-6">
              {Array.from({ length: 3 }, (_, index) => (
                <div key={index} className="flex flex-col gap-3">
                  <Skeleton className="h-10 w-2/3 self-end rounded-lg" />
                  <div className="flex flex-col gap-2">
                    <Skeleton className="h-3.5 w-48" />
                    <Skeleton className="h-3.5 w-full" />
                    <Skeleton className="h-3.5 w-5/6" />
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="shrink-0 border-t border-line bg-raised px-4 pt-3 pb-2">
            <div className="mb-2 flex items-center gap-2">
              <Skeleton className="h-7 w-16" />
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="ml-auto h-7 w-28" />
            </div>
            <Skeleton className="h-6 w-full" />
          </div>
        </div>
      </PageBody>
    </Page>
  );
}
