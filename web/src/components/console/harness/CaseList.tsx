import Link from "next/link";
import type { CaseLink } from "@/lib/views/harness/page-model";

/** Cases by what the person asked, each with a link to its turn. */
export function CaseList({ cases }: { cases: readonly CaseLink[] }) {
  return (
    <ul className="flex flex-col gap-1.5">
      {cases.map(({ id, href, ask }) => (
        <li key={id} className="min-w-0 text-ui">
          <Link
            href={href}
            className="line-clamp-2 rounded-md text-fg-muted outline-none hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus"
          >
            {ask}
          </Link>
        </li>
      ))}
    </ul>
  );
}
