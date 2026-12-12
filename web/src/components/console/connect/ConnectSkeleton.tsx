import { Page, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import {
  SkeletonBody,
  SkeletonField,
  SkeletonRoot,
  SkeletonSection,
} from "@/components/console/settings/skeleton-parts";
import { CONNECT_PAGE_DESCRIPTION, CONNECT_PAGE_TITLE } from "./copy";

/** /connect while it loads: its real header, then the code field and the request's card. */
export function ConnectSkeleton() {
  return (
    <Page>
      <PageHeader title={CONNECT_PAGE_TITLE} description={CONNECT_PAGE_DESCRIPTION} />
      <SkeletonRoot label="Loading the device request…">
        <SkeletonBody>
          <SkeletonSection>
            <SkeletonField />
            <Skeleton className="h-9 w-40" />
          </SkeletonSection>
        </SkeletonBody>
      </SkeletonRoot>
    </Page>
  );
}
