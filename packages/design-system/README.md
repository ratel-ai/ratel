# @ratel/design-system

Semantic tokens and UI primitives shared by both Ratel editions. Built on
[Base UI](https://base-ui.com) and Tailwind v4; brand palette, fonts and assets come from
[`@ratel/brand`](../brand/README.md).

## Use

In the app's global stylesheet, after Tailwind:

```css
@import "tailwindcss";
@import "@ratel/design-system/styles.css";
```

`styles.css` imports the brand theme, defines the semantic tokens (`bg-app`, `text-fg-muted`,
`border-line`, `bg-accent`, ...) in dark and, under `[data-theme="light"]`, in light (DESIGN.md,
Color), the z-index scale and the focus floor, and registers the
components with `@source`, so Tailwind generates their classes. The app adds the package to
`transpilePackages`.

```tsx
import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
```

Each file in `src/components/` is its own entry point. Components use only the semantic tokens,
never raw colors.

The rules for using them, and for any UI in the platform, are in [`DESIGN.md`](DESIGN.md).

## Layout

| Path | Contents |
|---|---|
| `src/styles.css` | tokens (dark on `:root`, light on `[data-theme="light"]`), utilities, focus styles; `surface-glass` and `surface-glass-inner`, the soft glass of what floats over the page (the floating agent; solid with reduced transparency or without backdrop blur), and `surface-card` and `surface-card-inner`, a solid raised card that sits in the page (the agent's cards on the Overview); `paper` (`--ds-paper`), the engraving's paper, the same in both themes, behind the agent's portrait |
| `src/ratel.css` | the brand's palette and type names (`canvas`, `cream`, `forest`, ...) on the semantic tokens, and the global classes `.eyebrow`, `.card-enter`, `.card-stack-enter` (the top card of a stack comes forward), `.scroll-away` (a scroll-driven move up and shrink as an element leaves the screen), `.tabular` (also on `.font-mono`), `.pixel-header`, `.pixel-grid` and `.pixel-grid-fade`, `.dot-field`, the dialog entry (`.dialog-enter`, `.dialog-scrim-enter`), the onboarding exit (`.onboarding-settle`, `.onboarding-dissolve`) and the Health score's early-reading motion (`.score-beat`, `.score-wave`, `.live-dot`) |
| `src/scroll-fade.css` | shadcn's `scroll-fade` utilities (`scroll-fade-x`, `-y`, `-t`, `-b`, `-s`, `-e`, sizes, `scroll-fade-none`) and `no-scrollbar`, copied from the `shadcn` package; put a fade on the element that scrolls |
| `src/components/scroll-area.tsx` | `ScrollArea`: a row that scrolls sideways instead of wrapping, edges faded with `scroll-fade-x`, no scrollbar; CSS only (every MCP App view carries the classes the design system names). `CodeBlock` puts its sample switch in one |
| `src/cn.ts` | `clsx` plus a `tailwind-merge` that knows the custom scale |
| `src/components/*.tsx` | primitives |
| `src/components/*.ts` | pure logic: keyboard, sorting, tree, peek URL state, the task colors (`task-colors.ts`), the reduced-motion hook |
| `src/components/entity.tsx` | the product's nouns as pins and icons (`NounIcon`, `ToolPin`, `TaskPin`, `IntentPin`) |
| `test/` | `node:test` suites, run with `pnpm test` |
| `DESIGN.md` | the design language: principles, tokens, components, patterns, copy |
