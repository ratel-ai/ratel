import { buttonVariants } from "@ratel/design-system/button-variants";
import Link from "next/link";

/**
 * Links from an agent's or an MCP server's page to Health, Tasks and Intents for that source alone
 * (FCI-85, `sourceViewHrefs`).
 */
export function SourceViewLinks({
  hrefs,
}: {
  hrefs: { health: string; tasks: string; intents: string };
}) {
  return (
    <nav aria-label="Views of this source" className="inline-flex items-center gap-1">
      <Link href={hrefs.health} className={buttonVariants({ variant: "secondary", size: "md" })}>
        Health
      </Link>
      <Link href={hrefs.tasks} className={buttonVariants({ variant: "secondary", size: "md" })}>
        Tasks
      </Link>
      <Link href={hrefs.intents} className={buttonVariants({ variant: "secondary", size: "md" })}>
        Intents
      </Link>
    </nav>
  );
}
