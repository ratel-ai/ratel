import { Skeleton } from "@ratel/design-system/states";
import { SettingsFrameSkeleton } from "@/components/console/settings/SettingsFrame";
import {
  SkeletonBody,
  SkeletonCode,
  SkeletonField,
  SkeletonRoot,
  SkeletonSection,
  SkeletonStats,
  SkeletonTable,
} from "@/components/console/settings/skeleton-parts";
import { projectSettingsTabs } from "@/lib/console/settings/tabs";

export type SettingsSkeletonVariant = "general" | "api-keys" | "developer" | "danger";

/**
 * The project settings tabs' labels, in order: General, API keys, Developer, Danger zone (the
 * ones every reader gets; Notifications joins them once the layout knows the project's flags).
 */
export const PROJECT_SETTINGS_TAB_LABELS = projectSettingsTabs("").map((tab) => tab.label);

/** Each variant's tab, as its index in PROJECT_SETTINGS_TAB_LABELS. */
const VARIANT_TAB: Record<SettingsSkeletonVariant, number> = {
  general: 0,
  "api-keys": 1,
  developer: 2,
  danger: 3,
};

/**
 * A project settings tab while it loads. Inside the settings layout only the
 * tab's body shows (the header stays); `withHeader` draws the real header and
 * tabs too (its own tab selected), for routes outside the layout.
 */
export function SettingsSkeleton({
  variant,
  withHeader = false,
}: {
  variant: SettingsSkeletonVariant;
  withHeader?: boolean;
}) {
  const body = (
    <SkeletonRoot label="Loading settings…">
      <SkeletonBody wide={variant === "developer"}>
        <SettingsSkeletonBody variant={variant} />
      </SkeletonBody>
    </SkeletonRoot>
  );
  if (!withHeader) return body;
  return (
    <SettingsFrameSkeleton
      labels={PROJECT_SETTINGS_TAB_LABELS}
      label="Project settings"
      active={VARIANT_TAB[variant]}
    >
      {body}
    </SettingsFrameSkeleton>
  );
}

function SettingsSkeletonBody({ variant }: { variant: SettingsSkeletonVariant }) {
  switch (variant) {
    case "general":
      return (
        <SkeletonSection>
          <SkeletonField />
          <Skeleton className="h-8 w-24" />
        </SkeletonSection>
      );
    case "api-keys":
      return (
        <>
          <SkeletonSection action>
            <SkeletonTable rows={3} columns={6} />
          </SkeletonSection>
          <SkeletonSection>
            <SkeletonCode lines={2} />
            <SkeletonCode lines={8} />
          </SkeletonSection>
        </>
      );
    case "developer":
      return (
        <>
          <SkeletonSection action>
            <SkeletonStats count={3} />
          </SkeletonSection>
          <SkeletonSection action>
            <div className="flex gap-2">
              <Skeleton className="h-8 w-40" />
              <Skeleton className="h-8 w-40" />
            </div>
            <SkeletonTable rows={8} columns={5} />
          </SkeletonSection>
        </>
      );
    case "danger":
      return (
        <SkeletonSection>
          <Skeleton className="h-16 w-full max-w-3xl rounded-lg" />
        </SkeletonSection>
      );
  }
}
