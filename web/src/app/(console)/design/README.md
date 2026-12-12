# Design-system gallery (`/design`)

One page that shows each `@ratel/design-system` component in its states, for proof and review. There is no Storybook.

## Open it

1. Start the database: `docker compose up db`.
2. Start the app: `pnpm --filter @ratel/platform dev`.
3. Sign in, then open <http://localhost:3000/design>.
4. Use the Light / Dark switch in the header to compare the themes. It changes this visit only, not your saved theme.

A production build answers 404 on `/design`, unless `RATEL_EXPERIMENTAL_FEATURES=1` is set (`gate.ts`). No nav entry links to it.

## Files

One file per component group, so each task changes only its own file:

| File | Components |
| --- | --- |
| `controls.tsx` | Button, IconButton, Input, Textarea, Field, Select, FilterBar, Tabs, SegmentedControl, Switch, Checkbox, Badge, StatusDot |
| `tables.tsx` | DataTable (sorted, selected, compact, loading, empty), ToolPin, TaskPin, IntentPin |
| `numbers.tsx` | StatRow, the chart palette, the task colors |
| `overlays.tsx` | Menu, Dialog, ConfirmDialog |
| `chrome.tsx` | PageHeader, TabNav |

`specimen.tsx` holds the layout helpers (`GallerySection`, `Specimen`, `State`). Add a new component to its group's file. Add a group as a new file and list it in `page.tsx`.
