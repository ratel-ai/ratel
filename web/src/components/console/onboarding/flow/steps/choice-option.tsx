import { cn } from "@ratel/design-system/cn";

/** One choice of a step's radio list: a name, a line under it, a dot that fills. */
export function ChoiceOption({
  group,
  selected,
  onSelect,
  value,
  name,
  detail,
  note,
}: {
  /** The radio group's name. */
  group: string;
  selected: boolean;
  onSelect: () => void;
  value: string;
  name: string;
  detail: string;
  /** A quiet line under the detail about what is not there yet (a template's missing data). */
  note?: string;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-xl px-4 py-3 ring-1 transition-colors duration-150 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus",
        selected ? "bg-hover ring-line" : "ring-line/40 hover:bg-hover/60",
      )}
    >
      <input
        type="radio"
        name={group}
        value={value}
        checked={selected}
        onChange={onSelect}
        className="sr-only"
      />
      <span
        aria-hidden
        className={cn(
          "mt-1 flex size-3.5 shrink-0 items-center justify-center rounded-full ring-1",
          selected ? "ring-accent" : "ring-fg-faint",
        )}
      >
        {selected ? <span className="size-2 rounded-full bg-accent" /> : null}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-ui font-medium text-fg">{name}</span>
        <span className="text-xs text-pretty text-fg-subtle">{detail}</span>
        {note ? <span className="text-xs text-pretty text-fg-subtle">{note}</span> : null}
      </span>
    </label>
  );
}
