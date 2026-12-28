# Rail icon scenes

Each rail icon plays a short scene while its row is hovered or focused from the keyboard. One
icon is two files here:

- `<icon>.ts`: the drawing. `createLucideIcon` with the Lucide original's shapes, cut into parts
  that each carry a class `nv-<icon>-<part>`. Shapes may be added (a spark, a sound wave, a copy
  of a page) and paths may be split or redrawn, as long as the icon at rest looks exactly like
  the Lucide original.
- `<icon>.css`: the scene. Imported by `../nav-icon-motion.css`.

`../nav-icons.ts` maps each rail item to its icon. `../icon-motion.ts` sets `data-nav-motion` on
the row while it is hovered, and keeps it on until the cycle ends after the pointer leaves.

## Rules for a scene

1. Every rule sits in `@media (prefers-reduced-motion: no-preference)` and starts with
   `[data-nav-motion] .nv-<icon>-<part>`. Keyframes are named `nv-<icon>-<...>`.
2. Every part of one icon runs one cycle, the same duration, `linear infinite`. Stagger inside
   the keyframes (percentages), never with `animation-delay`: the row stops the loop at a cycle's
   end, and all parts must be at rest there.
3. The cycle starts and ends at rest: `0%` and `100%` look like the icon at rest, so the loop has
   no seam. A turn that ends on a symmetric pose (a gear by one tooth, an orbit by half a turn)
   counts as at rest.
4. A part that only shows while moving starts with the attribute `opacity: "0"`, so the icon at
   rest and the loading placeholder never show it.
5. Springs: sample them into `linear()` with `node scripts/spring-easing.mjs <zeta> <omega>`
   (from `web/`) and write them per keyframe (`animation-timing-function` inside `@keyframes`
   can't read a CSS variable).
6. Coordinates are the 24-unit view box: `transform-box: view-box` with `transform-origin` in
   `px` of that box. The icon draws at 16 px with a 1.5 stroke, so a motion under 0.75 units is
   lost.
7. Safari doesn't animate the CSS `d` property: a path morph needs a fallback that still reads
   well (it simply doesn't play).

## Preview

From `web/`, render every frame of a cycle into a strip and a GIF:

```sh
pnpm exec tsx scripts/nav-icon-preview.mts --out ../.beluga/scratch/preview --icons overview,health --ms 2400 --step 40
```

The first and last frames of a cycle must match.
