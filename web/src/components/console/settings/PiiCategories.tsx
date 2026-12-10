"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Checkbox } from "@ratel/design-system/checkbox";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import type { PiiGroup, PiiType } from "@/lib/ingest/pii/catalogue";
import type { PiiSelection } from "@/lib/ingest/pii/presets";
import { type TypeGroup, typeGroups } from "@/lib/ingest/pii/settings-view";

/**
 * The template: a row per category, with one box for the whole category. A row opens in place to
 * list the category's types with their examples, where single types switch.
 */
export function CategoryList({
  selection,
  canChange,
  onSwitchGroup,
  onSwitch,
  onReset,
}: {
  selection: PiiSelection;
  canChange: boolean;
  onSwitchGroup: (group: PiiGroup, on: boolean) => void;
  onSwitch: (type: PiiType, on: boolean) => void;
  onReset: () => void;
}) {
  const [open, setOpen] = useState<ReadonlySet<PiiGroup>>(() => new Set());
  const changed = Object.keys(selection.overrides).length > 0;
  const groups = typeGroups(selection);
  const all = groups.flatMap((group) => group.types);
  const count = all.filter((type) => type.checked).length;
  const toggle = (group: PiiGroup) => {
    const next = new Set(open);
    if (!next.delete(group)) next.add(group);
    setOpen(next);
  };
  return (
    <div className="flex flex-col gap-3" data-pii-template>
      <div className="flex h-7 items-center gap-3" data-pii-count-row>
        <p className="text-ui text-fg-muted">
          {count} of {all.length} types on.
        </p>
        {canChange && changed ? (
          <div data-reset>
            <Button type="button" size="sm" variant="outline" onClick={onReset}>
              Reset to template
            </Button>
          </div>
        ) : null}
      </div>
      <div className="flex max-w-3xl flex-col divide-y divide-line rounded-md border border-line">
        {groups.map((group) => {
          const on = group.types.filter((type) => type.checked).length;
          const expanded = open.has(group.id);
          const panel = `pii-types-${group.id}`;
          return (
            <div
              key={group.id}
              data-pii-group={group.id}
              data-chosen={group.chosen}
              data-open={expanded ? "" : undefined}
              className="flex flex-col"
            >
              <div className="flex items-center gap-2 px-3 py-1.5">
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={panel}
                  aria-label={`${expanded ? "Hide" : "Show"} the types of ${group.label}`}
                  onClick={() => toggle(group.id)}
                  className="-ml-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle outline-none transition-colors hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <ChevronRight
                    aria-hidden
                    className={`size-3.5 transition-transform duration-160 motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}
                  />
                </button>
                <Checkbox
                  label={group.label}
                  checked={group.chosen === "all"}
                  indeterminate={group.chosen === "some"}
                  disabled={!canChange}
                  onCheckedChange={() => onSwitchGroup(group.id, group.chosen !== "all")}
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => toggle(group.id)}
                  className="ml-auto text-ui text-fg-subtle hover:text-fg"
                >
                  {on} of {group.types.length} types
                </button>
              </div>
              <div
                id={panel}
                data-pii-panel={expanded ? "open" : "closed"}
                aria-hidden={!expanded}
                inert={!expanded}
                className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
              >
                <div className="relative min-h-0 overflow-hidden">
                  <div className="border-t border-line bg-raised/40 py-1 pr-3 pl-10">
                    <CategoryTypes group={group} switchable={canChange} onSwitch={onSwitch} />
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The types of one category, each with its example before and after: an open row's body. */
export function CategoryTypes({
  group,
  switchable,
  onSwitch,
}: {
  group: TypeGroup;
  switchable: boolean;
  onSwitch: (type: PiiType, on: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-1" data-pii-category={group.id}>
      {group.types.map((type) => (
        <div
          key={type.id}
          data-pii-type={type.id}
          data-checked={type.checked ? "" : undefined}
          className="flex flex-col gap-0.5 py-1"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Checkbox
              label={type.label}
              checked={type.checked}
              disabled={!switchable}
              onCheckedChange={(on) => onSwitch(type.id, on)}
            />
            {type.badge ? <Badge>{type.badge}</Badge> : null}
          </div>
          <p className="min-w-0 truncate pl-6 font-mono text-xs text-fg-muted">
            <span>{type.original}</span>
            <span aria-hidden className="px-1.5 text-fg-faint">
              →
            </span>
            <span className="sr-only"> is stored as </span>
            <span className="text-fg">{type.masked}</span>
          </p>
        </div>
      ))}
    </div>
  );
}
