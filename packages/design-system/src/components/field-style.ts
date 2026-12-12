/**
 * The one look of a place to write or choose (DESIGN.md, Components): the field surface, a light
 * border, one short shadow in light only, and a green focus ring with a halo. Input, Textarea,
 * SearchInput and the Select trigger share it, so they read as one family. Height stays 32 px.
 */
export const FIELD_SURFACE =
  "rounded-md border border-line-strong bg-field text-ui text-fg shadow-control outline-none transition-[border-color,box-shadow] duration-120 placeholder:text-fg-faint hover:border-line-active focus-visible:border-focus focus-visible:ring-3 focus-visible:ring-focus/20 aria-invalid:border-danger aria-invalid:focus-visible:ring-danger/20";

/** A field that cannot change: a quieter border, no shadow, subtle text. */
export const FIELD_DISABLED =
  "disabled:cursor-not-allowed disabled:border-line disabled:text-fg-subtle disabled:shadow-none disabled:hover:border-line data-disabled:cursor-not-allowed data-disabled:border-line data-disabled:text-fg-subtle data-disabled:shadow-none";
