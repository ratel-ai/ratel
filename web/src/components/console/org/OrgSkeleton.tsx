import { PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import type { ReactNode } from "react";
import { MCP_DESCRIPTION_LEAD } from "@/components/console/org/copy";
import {
  SkeletonBody,
  SkeletonCode,
  SkeletonField,
  SkeletonSection,
  SkeletonTable,
} from "@/components/console/settings/skeleton-parts";

export type OrgSkeletonVariant =
  | "organizations"
  | "projects"
  | "members"
  | "billing"
  | "integrations"
  | "mcp"
  | "settings"
  | "danger";

type HeaderVariant = Exclude<OrgSkeletonVariant, "settings" | "danger">;

/** The MCP guide's sentence, the organization's name held. */
const MCP_DESCRIPTION = (
  <>
    {MCP_DESCRIPTION_LEAD} <TextPlaceholder className="w-28" />.
  </>
);

/**
 * The header each organization page draws while it loads: its own title and sentence, a
 * placeholder only where the organization's data goes (its name, its plan), and the place of a
 * button that needs the organization held. A project's MCP page draws the Integrations guide
 * under its own title.
 */
const HEADERS: Record<HeaderVariant, { title: string; description?: ReactNode; button?: string }> =
  {
    organizations: { title: "Organizations", button: "w-40" },
    projects: { title: "Projects", button: "w-32" },
    members: { title: "Members", button: "w-36" },
    billing: {
      title: "Billing",
      description: (
        <>
          <TextPlaceholder className="w-28" /> is on the <TextPlaceholder className="w-12" /> plan.
        </>
      ),
    },
    integrations: { title: "Integrations", description: MCP_DESCRIPTION },
    mcp: { title: "MCP", description: MCP_DESCRIPTION },
  };

/**
 * An organization page while it loads: the page's real header, then the sections and rows it
 * draws, so nothing moves when it lands. `body` draws only the page body, for tabs under the
 * settings layout's header (Settings and Danger zone have no header of their own).
 */
export function OrgSkeleton({
  variant,
  body = false,
}: {
  variant: OrgSkeletonVariant;
  body?: boolean;
}) {
  const header = variant === "settings" || variant === "danger" || body ? null : HEADERS[variant];
  return (
    <div
      data-page={header ? "v2" : undefined}
      role="status"
      aria-busy="true"
      className="flex min-h-full flex-col"
    >
      <span className="sr-only">Loading…</span>
      {header ? (
        <PageHeader
          title={header.title}
          description={header.description}
          actions={header.button ? <Skeleton className={`h-8 ${header.button}`} /> : undefined}
        />
      ) : null}
      <div aria-hidden className="flex flex-col">
        <SkeletonBody>
          <OrgSkeletonBody variant={variant} />
        </SkeletonBody>
      </div>
    </div>
  );
}

function OrgSkeletonBody({ variant }: { variant: OrgSkeletonVariant }) {
  switch (variant) {
    case "organizations":
      return (
        <SkeletonSection>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 3 }, (_, index) => (
              <Skeleton key={index} className="h-28 rounded-xl" />
            ))}
          </div>
        </SkeletonSection>
      );
    case "projects":
      return (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Skeleton className="h-8 w-64" />
            <Skeleton className="ml-auto h-3 w-24" />
          </div>
          <SkeletonTable rows={4} columns={3} />
        </div>
      );
    case "members":
      return (
        <>
          <SkeletonSection>
            <SkeletonTable rows={4} columns={3} />
          </SkeletonSection>
          <SkeletonSection>
            <SkeletonTable rows={2} columns={3} />
          </SkeletonSection>
        </>
      );
    case "billing":
      return (
        <>
          <SkeletonSection action>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {Array.from({ length: 4 }, (_, index) => (
                <Skeleton key={index} className="h-80 rounded-lg" />
              ))}
            </div>
          </SkeletonSection>
          <SkeletonSection>
            <div className="grid gap-4 xl:grid-cols-2">
              <Skeleton className="h-72 rounded-lg" />
              <Skeleton className="h-72 rounded-lg" />
            </div>
          </SkeletonSection>
        </>
      );
    case "integrations":
    case "mcp":
      return (
        <>
          <SkeletonSection>
            <Skeleton className="h-8 w-96 max-w-full" />
            <SkeletonCode lines={4} />
          </SkeletonSection>
          <SkeletonSection>
            <Skeleton className="h-48 w-full rounded-lg" />
          </SkeletonSection>
        </>
      );
    case "settings":
      return (
        <SkeletonSection>
          <SkeletonField />
          <SkeletonField />
          <Skeleton className="h-8 w-24" />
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
