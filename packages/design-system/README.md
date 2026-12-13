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

## Tokens added in the console revamp

| Token | Tailwind | Use |
|---|---|---|
| `--ds-band` | `bg-band` | A table's header band, the segmented control's strip |
| `--ds-field` | `bg-field` | Fields, search and the select trigger (white in light) |
| `--ds-segment` | `bg-segment` | The chosen item of a segmented control |
| `--ds-switch-on`, `--ds-switch-thumb-on` | `bg-switch-on` | A switch or checkbox that is on: coral in both themes |
| `--ds-on-danger` | `text-on-danger` | Text on the danger fill: white in both themes |
| `--ds-shadow-card` | `shadow-card` | The short shadow of a surface on the page (a section, a table, a stat row); none in dark |
| `--ds-shadow-control` | `shadow-control` | A step stronger, under a control (a field, a select, a filled button, a raised segment); none in dark |
| `--ds-chart-1` to `-6`, `--ds-chart-mark`, `-mark-faint`, `-track` | `bg-chart-1`, ... | The chart family (DESIGN.md, Data visualization) |

`--font-pixel` is the brand's Geist Pixel Square, for key numbers only.

## Gallery

`/design` in the web app shows each component in its states, in light and dark, for proof and
review. It runs on a development server, or with `RATEL_EXPERIMENTAL_FEATURES=1`; no nav links to
it. See `web/src/app/(console)/design/README.md`. When a primitive changes, update its group's
file there.

## Layout

| Path | Contents |
|---|---|
| `src/styles.css` | tokens (dark on `:root`, light on `[data-theme="light"]`), utilities, focus styles; `surface-glass`, the soft glass of what floats over the page (the floating agent; solid with reduced transparency or without backdrop blur), `surface-card`, a solid raised card with a hairline border that sits in the page, and `surface-lifted`, a card with no border that reads as a card by depth and color (the agent's cards): its own color (`--ds-lift-base`) with a share of a tint (`tint-violet`, `tint-info`, `tint-success`, `tint-warning`, `tint-accent`; the page's ink without one; `--ds-lift-tint`), three shadows (`--ds-lift-shadow`), a small rise on hover, with the focus inside and with `data-lifted="true"` (`--ds-lift-shadow-up`, a stronger tint), none with `data-pile` or reduced motion; `data-mini` is a mini card (round ends, `--ds-lift-shadow-mini`), and `work-sheen` (`src/ratel.css`) is the light that runs over one while the agent works; `paper` (`--ds-paper`), the engraving's paper, the same in both themes, behind the agent's portrait |
| `src/ratel.css` | the brand's palette and type names (`canvas`, `cream`, `forest`, ...) on the semantic tokens, and the global classes `.eyebrow`, `.card-enter`, `.card-stack-enter` (the top card of a stack comes forward), `.scroll-away` (a scroll-driven move up and shrink as an element leaves the screen), `.tabular` (also on `.font-mono`), `.pixel-header`, `.pixel-grid` and `.pixel-grid-fade`, `.dot-field`, the dialog entry (`.dialog-enter`, 180 ms, no blur; `.dialog-scrim-enter`), the key numbers in the pixel face (`.numeral` 28 px, `.numeral-lg` 40 px), the one lucide stroke (1.15 px on screen, `--icon-stroke` to change it), the frame a table drops inside another surface, the onboarding exit (`.onboarding-settle`, `.onboarding-dissolve`) and the Health score's early-reading motion (`.score-beat`, `.score-wave`, `.live-dot`) |
| `src/scroll-fade.css` | shadcn's `scroll-fade` utilities (`scroll-fade-x`, `-y`, `-t`, `-b`, `-s`, `-e`, sizes, `scroll-fade-none`) and `no-scrollbar`, copied from the `shadcn` package; put a fade on the element that scrolls |
| `src/components/scroll-area.tsx` | `ScrollArea`: a row that scrolls sideways instead of wrapping, edges faded with `scroll-fade-x`, no scrollbar; CSS only (every MCP App view carries the classes the design system names). `CodeBlock` puts its sample switch in one |
| `src/cn.ts` | `clsx` plus a `tailwind-merge` that knows the custom scale |
| `src/components/*.tsx` | primitives |
| `src/components/*.ts` | pure logic: keyboard, sorting, tree, peek URL state, the task colors (`task-colors.ts`), the reduced-motion hook |
| `src/components/link-selection.ts`, `link-pending.tsx` | a nav whose selection moves on click: `LinkPending` marks a link while its page loads (Next's `useLinkStatus`), and the classes (`selectionLink`, `selectionMark`, the `SELECTION_SCOPE` and `SELECTION_BRANCH` groups) give the clicked link the selected look and make the current one let go. `TabNav`, `SideNav` and the console rail use them |
| `src/components/pending-reach.ts`, `pending.tsx` | what a load dims beyond its own control. `Pending` (for a transition) and `LinkPending` with a `reach` (for a link) put a hidden marker in the page; the classes dim the part that reloads: `DIM_FOR_PAGE` (another page, or a new organization or project), `DIM_FOR_SCOPE` (the rail, for a new organization or project), `DIM_FOR_BODY` (a page's body, for a control in its header; `PageBody` takes it), and `DIM_FOR_REGION` or `DIMMING_REGION` inside a `PENDING_REGION` group. A dim shows after 150 ms and never blocks input |
| `src/components/toast.tsx` | `toast()`, `closeToast(id)` and `<Toaster />`, one stack for the app. `action` is the Undo of a reversible change: it runs once, then the toast closes, also when it throws. `onClose` runs when the toast closes for any reason (its time ended, the reader closed it, `closeToast`, or its action ran, then after the action), so a change that waits for Undo is sent from there. The viewport carries `data-toaster`: a surface that closes on a press outside leaves a press on a toast alone. `<Toaster placement="docked" />` centres the stack where the app says with `--toast-dock-bottom`, `--toast-dock-x` and `--toast-dock-width`, in glass, and follows them in `--toast-dock-ms` (170ms by default) on a drawer's curve; there the toasts make a pile (Base UI's stacking: the newest in front, up to three, each older one a step higher (`--pile-step`, 10px by default) and 5% smaller, its words hidden), which does not open; a toast goes with its close button or a swipe to the side. `ToastProvider` holds the toasts' state for an app that reads it (`useToastCount()`, the toasts that show); a `Toaster` inside it has none of its own. `closeAllToasts()` closes them all. The default stays bottom right |
| `src/components/entity.tsx` | the product's nouns as plain text links (`ToolPin`, `TaskPin`, `IntentPin`; a skill keeps its icon, a task its color) and their icons (`NounIcon`) |
| `src/components/field-style.ts` | `FIELD_SURFACE` and `FIELD_DISABLED`, the one look of `Input`, `Textarea`, `SearchInput` and the `Select` trigger |
| `test/` | `node:test` suites, run with `pnpm test` |
| `DESIGN.md` | the design language: principles, tokens, components, patterns, copy |
