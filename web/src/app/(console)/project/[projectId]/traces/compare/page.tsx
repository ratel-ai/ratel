import { TextPlaceholder } from "@ratel/design-system/states";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { BackLink } from "@/components/console/traces/compare/BackLink";
import { TraceCompareSkeleton } from "@/components/console/traces/compare/TraceCompareSkeleton";
import {
  TRACE_COMPARE_BACK_LABEL,
  TraceCompareHeader,
  TraceCompareView,
} from "@/components/console/traces/compare/TraceCompareView";
import { TraceLifecycleComparison } from "@/components/console/traces/compare/TraceLifecycleEvents";
import { dbConfigured } from "@/lib/platform/db/request";
import { getProjectById } from "@/lib/platform/projects/queries";
import { summarizeTraceForComparison } from "@/lib/synthesis/traces/comparison";
import {
  getTraceSpansWithTruncation,
  listTraceLifecycleEvents,
  TRACE_SPAN_LIMIT,
} from "@/lib/synthesis/traces/queries";
import { buildTraceListHref } from "@/lib/synthesis/traces/record-table";
import { resolveTraceCompareIds, type TraceCompareSearchParams } from "@/lib/synthesis/traces/view";

export const metadata = { title: "Compare traces" };

type TraceComparePageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<TraceCompareSearchParams>;
};

type CompareAddress = { projectId: string; query: TraceCompareSearchParams };

/**
 * Two runs side by side: upstream's compare content, for a project the layout already guarded.
 *
 * Synchronous: the page draws its header (the back link, the title, each trace's name and id in a
 * small Suspense), then the comparison in its own, so a click shows the header before any read.
 */
export default function TraceComparePage({ params, searchParams }: TraceComparePageProps) {
  const address = Promise.all([params, searchParams]).then(
    ([{ projectId }, query]): CompareAddress => ({ projectId, query }),
  );
  return (
    <div className="flex flex-col gap-5">
      <TraceCompareHeader
        back={
          <Suspense fallback={<BackLink>{TRACE_COMPARE_BACK_LABEL}</BackLink>}>
            {address.then((compare) => (
              <CompareBack {...compare} />
            ))}
          </Suspense>
        }
        left={identity(address, "left")}
        right={identity(address, "right")}
      />
      <Suspense fallback={<TraceCompareSkeleton />}>
        {address.then((compare) => (
          <CompareBody {...compare} />
        ))}
      </Suspense>
    </div>
  );
}

type Side = "left" | "right";

/** One trace's name and id in the header: each in a small Suspense on the shared read. */
function identity(address: Promise<CompareAddress>, side: Side) {
  return {
    name: (
      <Suspense fallback={<TextPlaceholder className="w-48" />}>
        {address.then((compare) => (
          <TraceName {...compare} side={side} />
        ))}
      </Suspense>
    ),
    traceId: (
      <Suspense fallback={<TextPlaceholder className="w-40" />}>
        {address.then((compare) => (
          <TraceIdOf {...compare} side={side} />
        ))}
      </Suspense>
    ),
  };
}

/**
 * Both traces, once per request (React `cache`): the header's parts and the body each ask here.
 * Null without a database; not found for an address that does not name two traces of the project.
 */
const readComparison = cache(async (projectId: string, queryKey: string) => {
  if (!(await dbConfigured())) return null;
  const query = JSON.parse(queryKey) as TraceCompareSearchParams;
  const traceIds = resolveTraceCompareIds(query);
  if (!traceIds) notFound();

  const project = await getProjectById(projectId);
  if (!project) notFound();
  const [leftLoad, rightLoad] = await Promise.all([
    getTraceSpansWithTruncation(project.id, traceIds[0]),
    getTraceSpansWithTruncation(project.id, traceIds[1]),
  ]);
  if (leftLoad.spans.length === 0 || rightLoad.spans.length === 0) {
    notFound();
  }
  const [leftLifecycleEvents, rightLifecycleEvents] = await Promise.all([
    listTraceLifecycleEvents(project.id, traceIds[0]),
    listTraceLifecycleEvents(project.id, traceIds[1]),
  ]);

  const backHref = buildTraceListHref(`/project/${project.id}/traces`, {
    ...query,
    project: project.slug,
    a: undefined,
    b: undefined,
  });
  return {
    backHref,
    left: {
      summary: summarizeTraceForComparison(leftLoad.spans),
      truncated: leftLoad.truncated,
      events: leftLifecycleEvents,
    },
    right: {
      summary: summarizeTraceForComparison(rightLoad.spans),
      truncated: rightLoad.truncated,
      events: rightLifecycleEvents,
    },
  };
});

function read({ projectId, query }: CompareAddress) {
  return readComparison(projectId, JSON.stringify(query));
}

async function CompareBack(compare: CompareAddress) {
  const comparison = await read(compare);
  return <BackLink href={comparison?.backHref}>{TRACE_COMPARE_BACK_LABEL}</BackLink>;
}

async function TraceName({ side, ...compare }: CompareAddress & { side: Side }) {
  return (await read(compare))?.[side].summary.rootName ?? null;
}

async function TraceIdOf({ side, ...compare }: CompareAddress & { side: Side }) {
  const traceId = (await read(compare))?.[side].summary.traceId;
  return traceId ? <span title={traceId}>{traceId}</span> : null;
}

async function CompareBody(compare: CompareAddress) {
  const comparison = await read(compare);
  if (!comparison) {
    return (
      <p className="rounded-lg border border-accent-mark/40 bg-accent-mark/10 p-3 font-mono text-xs text-cream-dim">
        No database connected yet. Traces become available once setup finishes.
      </p>
    );
  }
  const { left, right } = comparison;
  return (
    <TraceCompareView
      left={left.summary}
      right={right.summary}
      leftTruncated={left.truncated}
      rightTruncated={right.truncated}
      spanLimit={TRACE_SPAN_LIMIT}
      spanComparison={
        <TraceLifecycleComparison leftEvents={left.events} rightEvents={right.events} />
      }
    />
  );
}
