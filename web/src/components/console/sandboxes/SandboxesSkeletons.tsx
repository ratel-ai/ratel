import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { TabNavSkeleton } from "@ratel/design-system/tabs";
import type { SandboxSection } from "@/lib/views/sandboxes/paths";

/**
 * The Sandboxes pages while they load (DESIGN.md, Loading): each page's real header, a placeholder
 * only where the sandbox, build or builder decides the words, then the body's shape.
 */

/** A sandbox's sections, in tab order. Pull requests shows only with `githubRepositories` on. */
export const SANDBOX_SECTIONS: ReadonlyArray<{ section: SandboxSection; label: string }> = [
  { section: "playground", label: "Playground" },
  { section: "pull-requests", label: "Pull requests" },
  { section: "versions", label: "Versions" },
  { section: "secrets", label: "Secrets" },
  { section: "configuration", label: "Configuration" },
];

/** Under the Sandboxes title. */
export const SANDBOXES_DESCRIPTION = "The agents you pushed. Open one to try it in its Playground.";

const SANDBOXES_CRUMBS = [{ label: "Sandboxes" }];

/** Keys for n placeholders that never move. */
function slots(count: number): string[] {
  return Array.from({ length: count }, (_, n) => `slot-${n}`);
}

function Status() {
  return (
    <span role="status" className="sr-only">
      Loading sandboxes…
    </span>
  );
}

function Rows({ count }: { count: number }) {
  return (
    <div aria-hidden className="flex flex-col gap-2">
      {slots(count).map((slot) => (
        <Skeleton key={slot} className="h-10 w-full" />
      ))}
    </div>
  );
}

/** Sandboxes: the title, then the list. */
export function SandboxesListSkeleton() {
  return (
    <Page>
      <Status />
      <PageHeader
        title="Sandboxes"
        description={SANDBOXES_DESCRIPTION}
        actions={<Skeleton className="h-8 w-32" />}
      />
      <PageBody wide>
        <Rows count={5} />
      </PageBody>
    </Page>
  );
}

/**
 * One sandbox: the crumb to Sandboxes, its name waiting, and its tabs, this section selected. The
 * tabs every sandbox has; Pull requests too when that is the section asked for.
 */
export function SandboxSkeleton({ section }: { section: SandboxSection }) {
  const tabs = SANDBOX_SECTIONS.filter(
    (tab) => tab.section !== "pull-requests" || section === "pull-requests",
  );
  return (
    <Page>
      <Status />
      <PageHeader
        title={<TextPlaceholder className="w-48" />}
        crumbs={SANDBOXES_CRUMBS}
        tabs={
          <TabNavSkeleton
            label="Sandbox sections"
            labels={tabs.map(({ label }) => label)}
            active={tabs.findIndex((tab) => tab.section === section)}
          />
        }
      />
      <PageBody>
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-72 w-full" />
      </PageBody>
    </Page>
  );
}

/** A build, or the wizard that starts one: the crumb to Sandboxes, its title waiting, its stages. */
export function SandboxBuildSkeleton() {
  return (
    <Page>
      <Status />
      <PageHeader title={<TextPlaceholder className="w-56" />} crumbs={SANDBOXES_CRUMBS} />
      <PageBody>
        <Rows count={4} />
        <Skeleton className="h-40 w-full" />
      </PageBody>
    </Page>
  );
}
