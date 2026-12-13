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
    "transition-[background-color,border-color,color,box-shadow,scale] duration-120 ease-enter active:scale-[0.98] motion-reduce:active:scale-100",
    "outline-none focus-visible:ring-3 focus-visible:ring-focus/40",
    // Disabled reads as quiet text on a flat gray, not a faded color; a loading button keeps its color.
    "disabled:pointer-events-none data-disabled:pointer-events-none [&:is(:disabled,[data-disabled]):not([aria-busy])]:text-fg-faint [&:is(:disabled,[data-disabled]):not([aria-busy])]:shadow-none aria-busy:opacity-80",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0",
  ],
  {
    variants: {
      variant: {
        primary:
          "border-transparent bg-accent text-accent-fg shadow-control hover:bg-accent-hover [&:is(:disabled,[data-disabled]):not([aria-busy])]:bg-selected",
        secondary:
          "border-line-strong bg-raised text-fg shadow-control hover:border-line-active hover:bg-hover active:bg-selected [&:is(:disabled,[data-disabled]):not([aria-busy])]:border-line [&:is(:disabled,[data-disabled]):not([aria-busy])]:bg-transparent",
        ghost:
          "border-transparent bg-transparent text-fg-muted hover:bg-hover hover:text-fg active:bg-selected",
        danger:
          "border-transparent bg-danger-fill text-on-danger shadow-control hover:bg-danger-fill/90 [&:is(:disabled,[data-disabled]):not([aria-busy])]:bg-selected",
        outline: "border-line bg-transparent text-fg-muted hover:bg-selected/40 hover:text-fg",
      },
      size: {
        // An icon beside a 13 px label is 14 px; alone in its button it is 16 px.
        sm: "h-7 px-2.5 text-ui [&_svg:not([class*='size-'])]:size-3.5",
        md: "h-8 px-3 text-ui [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-7 text-ui [&_svg:not([class*='size-'])]:size-4",
        icon: "size-8 text-ui [&_svg:not([class*='size-'])]:size-4",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);
