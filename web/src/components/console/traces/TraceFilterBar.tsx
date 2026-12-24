"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { FilterBar, FilterChip, SearchInput } from "@ratel/design-system/filter-bar";
import { Popover, PopoverContent, PopoverTrigger } from "@ratel/design-system/popover";
import { SegmentedControl } from "@ratel/design-system/tabs";
import { Check, ChevronLeft, ChevronRight, ListFilter } from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useMemo,
  useReducer,
  useState,
} from "react";
import {
  type FilterField,
  filterChips,
  filterFields,
  hasFilters,
  searchText,
  type TraceFilterBarFacets,
  type TraceTab,
  withFilterToggled,
  withoutChip,
  withoutFilters,
  withSearchText,
} from "@/lib/synthesis/traces/v2/filters";
import { formatInteger } from "@/lib/synthesis/traces/v2/format";
import {
  type ReleaseSide,
  releaseSideOf,
  withReleaseSide,
} from "@/lib/synthesis/traces/v2/release-side";
import {
  needsUrlSync,
  searchBoxReducer,
  searchBoxState,
  searchToSend,
} from "@/lib/synthesis/traces/v2/search-box";
import { FILTER_FIELD_ICONS } from "./filter-field-icons";
import type { SearchUpdate } from "./navigation";

/** How long typing rests before the list follows it. */
const SEARCH_DEBOUNCE_MS = 300;
/** Values a field lists before its own search box appears. */
const SEARCHABLE_AFTER = 8;
/** The Release chip's key: the property parameter it reads. */
const RELEASE_CHIP = "prop.release";
/** The switch beside a picked release (RAT-2231), as Fixes has it. */
const RELEASE_SIDES: { value: ReleaseSide; label: string }[] = [
  { value: "before", label: "Before" },
  { value: "during", label: "During" },
  { value: "after", label: "After" },
];

const SEARCH_PLACEHOLDER: Readonly<Record<TraceTab, string>> = {
  runs: "Search by name…",
  spans: "Search steps by name…",
  logs: "Search logs by name…",
  rollup: "Search by name…",
};

/**
 * The one filter row for a Traces tab (DESIGN.md, Lists): search, the active
 * filters as chips, and "Filter" to add one from the values seen in the
 * window. Replaces v1's form, facet rail and inline brush, which filtered the
 * same records three ways.
 */
export function TraceFilterBar({
  tab,
  search,
  pending,
  facets,
  onSearchChange,
  end,
  searchable = true,
  entities = false,
  only,
  more,
  anchor,
}: {
  tab: TraceTab;
  /** The current query string, with its `?`. */
  search: string;
  /** A navigation is loading, so a value the search box sent may not be in `search` yet. */
  pending: boolean;
  facets: TraceFilterBarFacets;
  /** Applies a change. Every change here is a function of the newest query asked for, never a stale copy. */
  onSearchChange: (next: SearchUpdate, options?: { replace?: boolean }) => void;
  end?: ReactNode;
  /** False on a list without a name search (Sessions). */
  searchable?: boolean;
  /** `cloud-project-entities`: the rollup bar has the Agent and MCP server filters (RC-790). Off, their parameters are not filters. */
  entities?: boolean;
  /** The fields it offers; every one of the tab without it. */
  only?: readonly FilterField["id"][];
  /** More ways to add a filter, after "Filter": the trace property pickers of a console form. */
  more?: ReactNode;
  /** The bar's name for the agent's page tools (`data-agent-anchor`), on the bar itself. */
  anchor?: string;
}) {
  const taskNames = useMemo(
    () =>
      facets.task
        ? Object.fromEntries(facets.task.map(({ value, label }) => [value, label ?? value]))
        : undefined,
    [facets.task],
  );
  // RAT-2217: a Commit chip reads as the commit's tag, when the window's commits name one.
  const commitNames = useMemo(
    () =>
      facets.commit
        ? Object.fromEntries(facets.commit.map(({ value, label }) => [value, label ?? value]))
        : undefined,
    [facets.commit],
  );
  const options = useMemo(
    () => ({ entities, taskNames, commitNames }),
    [entities, taskNames, commitNames],
  );
  const chips = useMemo(() => filterChips(tab, search, options), [tab, search, options]);
  const fields = useMemo(
    () => filterFields(tab, search, facets, options).filter(({ id }) => !only || only.includes(id)),
    [tab, search, facets, options, only],
  );
  const filtered = hasFilters(tab, search, options);
  // RAT-2231: a page that offers the Release filter offers its side too, once one release is picked.
  const releaseSide = tab === "rollup" && facets.release ? releaseSideOf(search) : null;

  // What the box shows is kept apart from what the URL says (lib/traces/v2/
  // search-box.ts): typing never waits for a navigation to land, and the URL
  // only overwrites the text when it moved for another reason.
  const urlText = searchText(tab, search);
  const [box, dispatch] = useReducer(searchBoxReducer, urlText, searchBoxState);
  if (needsUrlSync(box, urlText, !pending))
    dispatch({ type: "url", value: urlText, settled: !pending });

  const send = (value: string) => {
    dispatch({ type: "sent", value });
    onSearchChange((current) => withSearchText(tab, current, value), {
      replace: true,
    });
  };
  const sendTyped = useEffectEvent(() => {
    const value = searchToSend(box);
    if (value !== null) send(value);
  });
  // Typing narrows the list once it rests. Every keystroke, and every change
  // from outside, restarts the wait, so a stale fragment is never sent.
  useEffect(() => {
    if (searchToSend(box) === null) return;
    const timer = setTimeout(() => sendTyped(), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [box]);

  return (
    <FilterBar
      data-agent-anchor={anchor}
      search={
        searchable ? (
          <NameSearch
            text={box.text}
            placeholder={SEARCH_PLACEHOLDER[tab]}
            onType={(text) => dispatch({ type: "typed", text })}
            onSubmit={() => {
              const value = searchToSend(box);
              if (value !== null) send(value);
            }}
          />
        ) : undefined
      }
      chips={
        <>
          {chips.map((chip) => (
            <Fragment key={chip.key}>
              <FilterChip
                field={chip.field}
                value={chip.value}
                title={chip.value}
                onRemove={() => onSearchChange((current) => withoutChip(current, chip))}
              />
              {chip.key === RELEASE_CHIP && releaseSide ? (
                <SegmentedControl
                  label="Before, during or after the release"
                  options={RELEASE_SIDES}
                  value={releaseSide.side}
                  onValueChange={(side: ReleaseSide) =>
                    onSearchChange((current) => withReleaseSide(current, side))
                  }
                />
              ) : null}
            </Fragment>
          ))}
        </>
      }
      addFilter={
        <>
          <AddFilter
            fields={fields}
            onToggle={(field, value) =>
              onSearchChange((current) => withFilterToggled(tab, current, field, value))
            }
          />
          {more}
          {filtered ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                dispatch({ type: "cleared" });
                onSearchChange((current) => withoutFilters(tab, current, options));
              }}
            >
              Clear filters
            </Button>
          ) : null}
        </>
      }
      end={end}
    />
  );
}

/** Typing narrows the list once it rests; Enter applies at once. */
function NameSearch({
  text,
  placeholder,
  onType,
  onSubmit,
}: {
  text: string;
  placeholder: string;
  onType: (text: string) => void;
  onSubmit: () => void;
}) {
  return (
    <form
      role="search"
      className="w-full max-w-64"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <SearchInput
        value={text}
        label={placeholder.replace("…", "")}
        placeholder={placeholder}
        onValueChange={onType}
        className="max-w-none"
      />
    </form>
  );
}

/**
 * "Filter": pick a field, then its values. Fields and values come from the
 * window's facets; a picked value shows a check and picking it again removes
 * it.
 */
function AddFilter({
  fields,
  onToggle,
}: {
  fields: readonly FilterField[];
  onToggle: (field: FilterField["id"], value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [fieldId, setFieldId] = useState<FilterField["id"] | null>(null);
  const [query, setQuery] = useState("");
  const field = fields.find((item) => item.id === fieldId) ?? null;
  const options = useMemo(() => {
    if (!field) return [];
    const needle = query.trim().toLowerCase();
    return needle
      ? field.options.filter((option) => option.label.toLowerCase().includes(needle))
      : field.options;
  }, [field, query]);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setFieldId(null);
          setQuery("");
        }
      }}
    >
      <PopoverTrigger render={<Button variant="ghost" size="sm" />}>
        <ListFilter aria-hidden />
        Filter
      </PopoverTrigger>
      <PopoverContent className="w-72 p-1" align="start">
        {field ? (
          <div className="flex flex-col">
            <div className="flex items-center gap-1 px-1 pt-0.5 pb-1">
              <Button
                variant="ghost"
                size="sm"
                className="px-1.5"
                onClick={() => {
                  setFieldId(null);
                  setQuery("");
                }}
              >
                <ChevronLeft aria-hidden />
                {field.label}
              </Button>
            </div>
            {field.options.length > SEARCHABLE_AFTER ? (
              <input
                type="search"
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                placeholder={`Find a ${field.label.toLowerCase()}…`}
                aria-label={`Find a ${field.label.toLowerCase()}`}
                className="mx-1 mb-1 h-8 rounded-md border border-line-strong bg-app px-2.5 text-ui text-fg outline-none placeholder:text-fg-faint focus-visible:border-fg-subtle max-md:text-base"
              />
            ) : null}
            <ul aria-label={`${field.label} values`} className="max-h-72 overflow-y-auto">
              {options.length === 0 ? (
                <li className="px-2 py-2 text-ui text-fg-subtle">No values match</li>
              ) : (
                options.map((option) => (
                  <li key={option.value}>
                    <button
                      type="button"
                      aria-pressed={option.selected}
                      onClick={() => {
                        onToggle(field.id, option.value);
                        setOpen(false);
                        setFieldId(null);
                        setQuery("");
                      }}
                      className={cn(
                        "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-ui text-fg outline-none hover:bg-hover focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset",
                      )}
                    >
                      <Check
                        aria-hidden
                        className={cn(
                          "size-3.5 shrink-0",
                          option.selected ? "text-fg" : "invisible",
                        )}
                      />
                      <span className="min-w-0 flex-1 truncate" title={option.label}>
                        {option.label}
                      </span>
                      {option.count !== undefined ? (
                        <span className="shrink-0 text-xs text-fg-subtle tabular-nums">
                          {formatInteger(option.count)}
                        </span>
                      ) : null}
                    </button>
                  </li>
                ))
              )}
            </ul>
          </div>
        ) : (
          <ul aria-label="Filter by">
            {fields.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => {
                    if (isSwitch(item)) {
                      onToggle(item.id, item.options[0].value);
                      setOpen(false);
                      return;
                    }
                    setFieldId(item.id);
                  }}
                  className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-ui text-fg outline-none hover:bg-hover focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
                >
                  <FieldIcon id={item.id} />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {isSwitch(item) ? (
                    <span className="text-xs text-fg-subtle">
                      {item.options[0].selected ? "On" : item.options[0].label}
                    </span>
                  ) : (
                    <ChevronRight aria-hidden className="size-3.5 text-fg-subtle" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** A one-value field (Failed only, Logs without a run) toggles from the field list. */
function isSwitch(field: FilterField): boolean {
  return field.options.length === 1 && (field.id === "status" || field.id === "unlinked");
}

/** A field's icon on the left of its menu item (RAT-2220). */
function FieldIcon({ id }: { id: keyof typeof FILTER_FIELD_ICONS }) {
  const Icon = FILTER_FIELD_ICONS[id];
  return <Icon aria-hidden className="size-4 shrink-0 text-fg-muted" strokeWidth={1.5} />;
}
