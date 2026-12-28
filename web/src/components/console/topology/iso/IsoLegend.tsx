import type { MapSystem } from "@/lib/views/project-entities/iso/model";
import { KINDS, LEGEND_KINDS } from "./iso-kinds";

/** One quiet line: the kinds of systems that this map has, the mark of a problem, and the width of a line. */
export function IsoLegend({ systems }: { systems: readonly MapSystem[] }) {
  const kinds = LEGEND_KINDS.filter((kind) => systems.some((system) => system.kind === kind));
  return (
    <div className="iso-legend">
      <ul
        data-control=""
        aria-label="Legend"
        className="-mx-3 -my-2 inline-flex max-w-full flex-wrap gap-x-4.5 gap-y-1 rounded-lg bg-app/90 px-3 py-2 text-fg-subtle text-ui"
      >
        {kinds.map((kind) => {
          const { icon: Icon, label } = KINDS[kind];
          return (
            <li key={kind} className="flex items-center gap-1.5 whitespace-nowrap">
              <Icon aria-hidden className="size-3.5 text-fg-faint" strokeWidth={1.5} />
              {label}
            </li>
          );
        })}
        {systems.some((system) => system.unhealthy) ? (
          <li className="flex items-center gap-1.5 whitespace-nowrap">
            <span aria-hidden className="iso-look-mark" />
            Needs a look
          </li>
        ) : null}
        <li className="flex items-center gap-1.5 whitespace-nowrap">
          <svg aria-hidden width={26} height={10} className="text-fg-faint/55">
            <path d="M0 5h9" stroke="currentColor" strokeWidth={1.5} />
            <path d="M14 5h12" stroke="currentColor" strokeWidth={7} />
          </svg>
          More calls
        </li>
      </ul>
    </div>
  );
}
