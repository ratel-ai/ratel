import { cva } from "class-variance-authority";

/**
 * The one button (DESIGN.md, Components). `primary` is green in light and cream in dark, and
 * appears once per view, for the action the view exists for; `secondary` is the default;
 * `ghost` is for toolbars and rows; `danger` is only for the confirming button
 * of a destructive dialog. `outline` belongs to the Micro style (DESIGN.md,
 * Declared exceptions).
 */
export const buttonVariants = cva(
  [
    "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border font-medium whitespace-nowrap select-none",
    "transition-[background-color,border-color,color,translate] duration-120 ease-enter active:translate-y-px",
    "outline-none focus-visible:ring-3 focus-visible:ring-focus/40",
    // Disabled reads as a flat gray block with quiet text, not a faded color (the action is not there).
    "disabled:pointer-events-none disabled:border-transparent disabled:bg-selected disabled:text-fg-subtle data-disabled:pointer-events-none data-disabled:border-transparent data-disabled:bg-selected data-disabled:text-fg-subtle",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  ],
  {
    variants: {
      variant: {
        primary:
          "border-transparent bg-accent text-accent-fg shadow-control hover:bg-accent-hover active:bg-accent-hover",
        secondary:
          "border-line-strong bg-raised text-fg shadow-control hover:border-line-active hover:bg-hover active:bg-selected",
        ghost:
          "border-transparent bg-transparent text-fg-muted hover:bg-hover hover:text-fg active:bg-selected",
        danger:
          "border-transparent bg-danger-fill text-on-danger hover:bg-danger-fill/90 active:bg-danger-fill/80",
        outline: "border-line bg-transparent text-fg-muted hover:bg-selected/40 hover:text-fg",
      },
      size: {
        sm: "h-7 px-2.5 text-ui",
        md: "h-8 px-3 text-ui",
        // An icon alone is 16 px; beside a label it is 14 px.
        "icon-sm": "size-7 text-ui [&_svg:not([class*='size-'])]:size-4",
        icon: "size-8 text-ui [&_svg:not([class*='size-'])]:size-4",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);
