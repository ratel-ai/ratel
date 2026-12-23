"use client";

import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Panel, usePeek } from "@ratel/design-system/panel";
import { Section } from "@ratel/design-system/section";
import { CircleSlash } from "lucide-react";
import { useState } from "react";
import { NounTitle } from "@/components/console/health/v2/NounTitle";
import { plural } from "@/components/console/sentiment/copy";
import { formatInteger, formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type {
  MissingAbilities,
  MissingAbilityRow,
} from "@/lib/views/health/missing-abilities/model";

/**
 * What people ask for and the agent has no tool for: one row per ability, most tasks first, each
 * opening in the Panel (`?peek=missing_ability:<key>`) with what to change.
 */
export function MissingAbilityList({ abilities }: { abilities: MissingAbilities }) {
  const { rows, belowMinimum, tasks } = abilities;
  const peek = usePeek();
  const open = rows.find((row) => row.id === peek.id) ?? null;
  // The last row's body while the panel animates out.
  const [shown, setShown] = useState<MissingAbilityRow | null>(open);
  if (open && open !== shown) setShown(open);
  const index = open ? rows.indexOf(open) : -1;
  const step = (by: 1 | -1) => {
    const next = rows[index + by];
    if (next) peek.open(next.id);
  };
  const columns: Column<MissingAbilityRow>[] = [
    {
      id: "issue",
      header: "Issue",
      className: "w-full max-w-0 min-w-32",
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-2.5 py-1.5" data-missing-ability={row.id}>
          <CircleSlash aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-fg-muted" />
          <span className="truncate font-medium text-fg">{row.title}</span>
        </span>
      ),
    },
    {
      id: "tasks",
      header: "Failed tasks",
      align: "right",
      width: "7rem",
      cell: (row) => (
        <span className="font-medium text-fg tabular-nums">{formatInteger(row.tasks)}</span>
      ),
    },
    {
      id: "sessions",
      header: "Sessions",
      align: "right",
      width: "6rem",
      hiddenBelow: "sm",
      cell: (row) => (
        <span className="text-fg-muted tabular-nums">{formatInteger(row.sessions)}</span>
      ),
    },
  ];
  return (
    <Section
      title={<NounTitle icon={CircleSlash}>Missing abilities</NounTitle>}
      description={`${plural(tasks, "task")} not completed because the agent cannot do what was asked.${
        belowMinimum.tasks > 0
          ? ` ${plural(belowMinimum.tasks, "task")} ${belowMinimum.tasks === 1 ? "is" : "are"} not listed: too few sessions for an issue.`
          : ""
      }`}
    >
      <div className="overflow-hidden rounded-lg border border-line" data-missing-abilities="">
        <DataTable
          caption="Abilities the agent is missing, most failed tasks first"
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          selectedKey={open?.id ?? null}
          onRowOpen={(row) => peek.open(row.id)}
        />
      </div>
      <Panel
        open={open !== null}
        onOpenChange={(next) => {
          if (!next) peek.close();
        }}
        closeOnOutsideClick
        title={shown?.title ?? ""}
        subtitle={shown ? `Tool related · ${plural(shown.sessions, "session")}` : undefined}
        onPrevious={index > 0 ? () => step(-1) : undefined}
        onNext={index >= 0 && index < rows.length - 1 ? () => step(1) : undefined}
      >
        {shown ? <MissingAbilityBody row={shown} /> : null}
      </Panel>
    </Section>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium text-fg-subtle">{title}</h3>
      {children}
    </section>
  );
}

/** One missing ability: what happened, and what to change. */
export function MissingAbilityBody({ row }: { row: MissingAbilityRow }) {
  return (
    <div className="flex flex-col gap-5" data-issue-panel={row.kind}>
      <Block title="Problem">
        <p className="text-sm text-fg">
          {row.other
            ? "The agent replied that it cannot do what was asked, and its reply names no single ability."
            : `In ${plural(row.tasks, "task")} the agent replied that it cannot ${row.ability ?? "do what was asked"}, and did nothing else.`}
        </p>
        <p className="text-xs text-fg-subtle">Last seen {formatTimestamp(row.lastSeenAt)}</p>
      </Block>
      <Block title="Fix">
        <p className="text-sm text-fg">{row.suggestion.what}</p>
        <ol className="list-decimal pl-5 text-ui text-fg">
          {row.suggestion.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </Block>
    </div>
  );
}
