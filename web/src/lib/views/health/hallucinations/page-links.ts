import {
  GROUP_LABEL,
  GROUP_MEANING,
  GROUP_OF,
  type HallucinationGroup,
  type HallucinationKind,
  KIND_LABEL,
  KIND_MEANING,
} from "@/lib/readings/trace-signals/hallucinations/kinds";
import { catalogEntryOf } from "@/lib/readings/trace-signals/self-corrections/issues";
import { turnTracesHref } from "@/lib/readings/trace-signals/view";
import {
  type FixCase,
  type FixRow,
  type FixWords,
  fixCount,
  fixWords,
  OPEN_REASON,
  type OpenRow,
  openTool,
} from "@/lib/views/health/hallucinations/fixes";
import type {
  GroupRow,
  HallucinationsPageModel,
  KindExample,
  KindRow,
  KindTool,
} from "@/lib/views/health/hallucinations/page-model";
import { hallucinationsHref } from "@/lib/views/health/hallucinations/paths";

/**
 * The page model with its words and links built, so the client components
 * take plain data: each group as a choice that narrows the page (or lets go
 * when it is the active one), each kind as a narrower choice inside its
 * group, with its tools named and its occurrences as links into Traces,
 * ringed on the call.
 */

export interface ToolView extends KindTool {
  toolName: string;
  requestedName: string | null;
}

export interface ExampleView {
  turnId: string;
  /** The call it is on; null once its step is gone. */
  eventId: string | null;
  occurredAt: string;
  /** The turn in Traces, on the call the finding sits on. */
  traceHref: string;
  /** The same turn opened in the Panel beside the list. */
  panelHref: string;
}

export interface KindView extends Omit<KindRow, "tools" | "examples"> {
  label: string;
  meaning: string;
  groupLabel: string;
  /** The page narrowed to this kind, or back to its whole group when it is the active one. */
  href: string;
  active: boolean;
  tools: ToolView[];
  examples: ExampleView[];
}

export interface GroupView extends Omit<GroupRow, "kinds"> {
  label: string;
  meaning: string;
  /** The page narrowed to this group; every group when it is the active one with no kind picked. */
  href: string;
  active: boolean;
  /** Whether following `href` leaves this group picked, so its kinds stay open. */
  staysPicked: boolean;
  kinds: KindView[];
}

export interface FixView extends Omit<FixRow, "cases">, FixWords {
  id: string;
  /** "10 times in 8 conversations". */
  count: string;
  cases: (FixCase & ExampleView)[];
}

/** Hallucinations of one kind on one tool with no fix yet. */
export interface OpenView extends Pick<OpenRow, "kind" | "occurrences"> {
  id: string;
  label: string;
  toolName: string;
  why: string;
  examples: ExampleView[];
}

export interface HallucinationsLinks {
  /** Every group, in their fixed order. */
  groups: GroupView[];
  /** The groups the table lists: the active one (with only the picked kind, when there is one), or all with an occurrence. */
  listed: GroupView[];
  /** What to change, for the kinds listed. */
  fixes: FixView[];
  /** The ones with no fix yet, for the kinds listed. */
  open: OpenView[];
  /** The page with no group picked. */
  allHref: string;
  activeGroup: HallucinationGroup | null;
  activeKind: HallucinationKind | null;
}

export function hallucinationsLinks(model: HallucinationsPageModel): HallucinationsLinks {
  const { projectId, windowDays: days, query } = model;
  const listsKind = (kind: HallucinationKind): boolean =>
    query.kind === null
      ? query.group === null || GROUP_OF[kind] === query.group
      : kind === query.kind;
  const exampleView = (kind: HallucinationKind, example: KindExample): ExampleView => ({
    turnId: example.turnId,
    eventId: example.eventId,
    occurredAt: example.occurredAt,
    traceHref: turnTracesHref(projectId, example.turnId, example.eventId),
    panelHref: hallucinationsHref(projectId, {
      days,
      group: query.group,
      kind: query.kind,
      open: kind,
      turn: example.turnId,
      call: example.eventId,
    }),
  });
  const groups = model.groups.map((group): GroupView => {
    const active = query.group === group.group;
    // Picking the active group again lets go of it, unless a kind is picked: then it widens back to the group.
    const staysPicked = !active || query.kind !== null;
    return {
      ...group,
      label: GROUP_LABEL[group.group],
      meaning: GROUP_MEANING[group.group],
      href: hallucinationsHref(projectId, { days, group: staysPicked ? group.group : null }),
      active,
      staysPicked,
      kinds: group.kinds.map((kind) => ({
        ...kind,
        label: KIND_LABEL[kind.kind],
        meaning: KIND_MEANING[kind.kind],
        groupLabel: GROUP_LABEL[group.group],
        href: hallucinationsHref(
          projectId,
          query.kind === kind.kind ? { days, group: group.group } : { days, kind: kind.kind },
        ),
        active: query.kind === kind.kind,
        tools: kind.tools.map((tool) => ({
          ...tool,
          toolName: catalogEntryOf(tool.toolId).id,
          requestedName: tool.requestedToolId,
        })),
        examples: kind.examples.map((example) => exampleView(kind.kind, example)),
      })),
    };
  });
  return {
    groups,
    listed: groups
      .filter((group) => group.occurrences > 0 && (query.group === null || group.active))
      .map((group) =>
        query.kind === null
          ? group
          : { ...group, kinds: group.kinds.filter((kind) => kind.active) },
      )
      .filter((group) => group.kinds.length > 0),
    fixes: model.fixes
      .filter((fix) => fix.kinds.some(listsKind))
      .map((fix) => ({
        ...fix,
        ...fixWords(fix, days),
        id: JSON.stringify([fix.type, fix.tool, fix.argument, fix.value]),
        count: fixCount(fix),
        cases: fix.cases.map((one) => ({ ...one, ...exampleView(one.kind, one) })),
      })),
    open: model.open
      .filter((row) => listsKind(row.kind))
      .map((row) => ({
        kind: row.kind,
        occurrences: row.occurrences,
        id: `${row.kind}:${row.toolId}:${row.reason}`,
        label: KIND_LABEL[row.kind],
        toolName: openTool(row),
        why: OPEN_REASON[row.reason],
        examples: row.examples.map((example) => exampleView(row.kind, example)),
      })),
    allHref: hallucinationsHref(projectId, { days }),
    activeGroup: query.group,
    activeKind: query.kind,
  };
}
