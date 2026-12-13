/**
 * The one look of a place to write or choose (DESIGN.md, Components): the field surface, a light
 * border, one short shadow in light only, and a green focus ring with a halo. Input, Textarea,
 * SearchInput and the Select trigger share it, so they read as one family. Height stays 32 px.
 */
export const FIELD_SURFACE =
  "rounded-md border border-line-strong bg-field text-ui text-fg shadow-control outline-none transition-[border-color,box-shadow] duration-120 placeholder:text-fg-faint hover:border-line-active focus-visible:border-focus focus-visible:ring-3 focus-visible:ring-focus/15 aria-invalid:border-danger";

/** A field that cannot change: faded, and the pointer says so. */
export const FIELD_DISABLED =
  "disabled:cursor-not-allowed disabled:opacity-50 data-disabled:cursor-not-allowed data-disabled:opacity-50";
