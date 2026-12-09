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

export type SettingsSkeletonVariant =
  | "general"
  | "api-keys"
  | "notifications"
  | "developer"
  | "danger"
  | "repositories";

/**
 * The project settings tabs' labels, in order: the ones every project has (Repositories joins them
 * once the layout knows the project's flags).
 */
export const PROJECT_SETTINGS_TAB_LABELS = projectSettingsTabs("").map((tab) => tab.label);

/** Each variant's tab, by its label, so a tab added between them moves nothing. */
const VARIANT_TAB: Record<SettingsSkeletonVariant, string> = {
  general: "General",
  "api-keys": "API keys",
  notifications: "Notifications",
  developer: "Developer",
  danger: "Danger zone",
  repositories: "Repositories",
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
      active={PROJECT_SETTINGS_TAB_LABELS.indexOf(VARIANT_TAB[variant])}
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
    case "notifications":
      return (
        <>
          <SkeletonSection action>
            <SkeletonTable rows={3} columns={3} />
          </SkeletonSection>
          <SkeletonSection>
            <SkeletonField />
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
    case "repositories":
      return (
        <SkeletonSection action>
          <SkeletonTable rows={3} columns={4} />
        </SkeletonSection>
      );
    case "danger":
      return (
        <SkeletonSection>
          <Skeleton className="h-16 w-full max-w-3xl rounded-lg" />
        </SkeletonSection>
      );
  }
}
