import { Skeleton } from "@ratel/design-system/states";
import {
  SkeletonBody,
  SkeletonField,
  SkeletonRoot,
  SkeletonSection,
} from "@/components/console/settings/skeleton-parts";

/** /connect's body while it loads, under the header the page draws: the code field and the request's card. */
export function ConnectSkeleton() {
  return (
    <SkeletonRoot label="Loading the device request…">
      <SkeletonBody>
        <SkeletonSection>
          <SkeletonField />
          <Skeleton className="h-9 w-40" />
        </SkeletonSection>
      </SkeletonBody>
    </SkeletonRoot>
  );
}
