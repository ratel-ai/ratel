import { PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import type { SandboxSection } from "@/lib/views/sandboxes/paths";

/**
 * The Sandboxes pages' bodies while they load (DESIGN.md, Loading): the body's shape. Each page
 * draws its real header itself, or a sandbox's layout draws it for its sections, outside the
 * Suspense, so a skeleton never draws one.
 */

/** A sandbox's sections, in tab order. */
export const SANDBOX_SECTIONS: ReadonlyArray<{ section: SandboxSection; label: string }> = [
  { section: "playground", label: "Playground" },
  { section: "pull-requests", label: "Pull requests" },
  { section: "versions", label: "Versions" },
  { section: "secrets", label: "Secrets" },
  { section: "configuration", label: "Configuration" },
];

/** Under the Sandboxes title. */
export const SANDBOXES_DESCRIPTION = "The agents you pushed. Open one to try it in its Playground.";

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

/** Sandboxes' body: the list. */
export function SandboxesListSkeleton() {
  return (
    <>
      <Status />
      <Rows count={5} />
    </>
  );
}

/**
 * One sandbox's section while it loads, under the header and tabs the sandbox's layout draws: the
 * section's controls, then its content.
 */
export function SandboxSkeleton() {
  return (
    <>
      <Status />
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-72 w-full" />
    </>
  );
}

/** A build, or the wizard that starts one: its stages. */
export function SandboxBuildSkeleton() {
  return (
    <PageBody>
      <Status />
      <Rows count={4} />
      <Skeleton className="h-40 w-full" />
    </PageBody>
  );
}
