"use client";

import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { useParams } from "next/navigation";
import { agentHealthHref } from "@/lib/readings/trace-signals/view";
import { SESSION_ISSUES_DESCRIPTION, SESSION_ISSUES_TITLE } from "./copy";

/**
 * The page's layout while it loads: the same header (crumb included, so the
 * title does not move when the data lands), the five figures, the switch
 * between the lists and the rows of the open one.
 */
export function SessionIssuesSkeleton() {
  const params = useParams<{ projectId?: string }>();
  const projectId = typeof params?.projectId === "string" ? params.projectId : null;
  return (
    <Page>
      <PageHeader
        title={SESSION_ISSUES_TITLE}
        crumbs={
          projectId ? [{ label: "Agent health", href: agentHealthHref(projectId) }] : undefined
        }
        description={SESSION_ISSUES_DESCRIPTION}
      />
      <PageBody>
        <div aria-hidden className="flex flex-col gap-6">
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line lg:grid-cols-5">
            {Array.from({ length: 5 }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: placeholders with no identity of their own
              <div key={i} className="flex flex-col gap-2 bg-app p-4 max-lg:last:col-span-2">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-7 w-16" />
                <Skeleton className="h-3 w-28" />
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-3">
            <Skeleton className="h-7 w-64" />
            <div className="flex flex-col">
              {Array.from({ length: 8 }, (_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: placeholders with no identity of their own
                <div key={i} className="flex h-12 items-center gap-6 border-b border-line px-3">
                  <Skeleton className="h-3 w-2/5" />
                  <Skeleton className="ml-auto h-3 w-12" />
                  <Skeleton className="h-3 w-12" />
                  <Skeleton className="h-3 w-16 max-md:hidden" />
                  <Skeleton className="h-3 w-16" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </PageBody>
    </Page>
  );
}
