# Ratel design language

Every UI change in the platform, in both editions, follows this document and is built from
`@ratel/design-system` and its tokens. Where older code disagrees, the code changes.

## Character

- **Sentence case everywhere**, buttons and titles included.
- **Green and cream act, coral signals.** Evergreen (light) and cream (dark) fill the primary
  action; coral marks what needs a look.
- **Dark first.** Dark is the default. Light is a second set of values for the same semantic
  tokens, on neutral surfaces (see Color, Light).
- **Pixel and dot-matrix are the signature** (see Brand).

## Principles

Six principles decide each screen (Revamp 1, December 2026). Each one closes a cause the audit
found.

1. **Action first, then data.** Each screen says at once what needs attention, how bad it is and
   what to do.
2. **What is fine stays quiet.** Only the exception is signaled. If everything has a color,
   nothing stands out.
3. **One action per screen.** One filled button. The other actions are there, one step back.
4. **One color, one meaning.** Green (cream in dark) acts, coral signals. Everything else is
   neutral, so a color is seen when it appears.
5. **One datum, one value.** The same number says the same thing on each page.
6. **The brand is in the details.** Pixel numerals on the numbers that count, the badger at the
   entrances. The rest is a quiet, careful interface.

Working rules that follow from them:

7. **Content first, chrome recedes.** Never a card in a card.
8. **Plain language over engine names.** No engine names, metrics, snake_case types or formulas
   on default views; they go behind "Details" (see Glossary).
9. **Show, don't explain.** At most one sentence under a title.
10. **No page ships with only its happy path.** The first visit, the busy day and the failure
    are designed too.
11. **Everything is a URL.** A copied link reopens the same view, panel and window.
12. **Keyboard first.** ⌘K, `[` for the sidebar, `g` to jump, `j`/`k`, `Enter`, `Esc`.
13. **Motion only shows where something went.**
14. **One way to do each thing.** A page that needs a variant grows the primitive, never forks it.

## Information architecture

At most 14 project items in the rail's list (the edition's own come
on top), under stage headings; the list scrolls when they do not fit. With `evals` on, three more
come before Catalog: Evals, Datasets and Sandboxes, so at most 17. MCP is not in the list: it sits in
the rail's footer and does not count. Nothing "Soon"; one home per concept and per
editable field; items the edition lacks are not rendered; moved pages redirect.

| Item | Answers | Contains |
|---|---|---|
| Overview | How is this project doing? | Widgets: Metrics, Agents and MCP servers, Health score, Needs attention. View mode to read, Edit to arrange |
| Agent health | What does my agent get wrong? | The Health score, Failing turns, Detours and corrections, Wasted calls and time, Tidying |
| Self-corrections | Where does my agent go back on itself? | How often, where, what it said, what to change |
| Traces | What happened in a run? | Runs, Spans, Logs |
| Catalog | What can my agent use? | Tools, Skills, Test |
| Intents | What do people want, and what next? | All intents, Flows, Map |
| Improvements | What should I change? | Fixes, Quality, Adaptive ranking |
| MCP (rail footer) | How do I connect an agent to Ratel? | The organization's MCP connection guide, the key choice on this project |
| Evals (`evals`) | How are my evals doing? | A chart of the score of each eval over its runs, then the evals; one eval has its runs |
| Datasets (`evals`) | What inputs do my evals run? | The datasets; one dataset has its rows, or its query |
| Sandboxes (`evals`) | What agents can an eval run? | The pushed sandboxes; one sandbox has its Playground |
| Settings | Project configuration | General, API keys, Notifications, Developer, Danger zone; with `githubRepositories`, a `SideNav` of the sections and one panel |

With `consoleRevamp` (Gian's revamp, FCI-39), the project rail has 10 entries in the order of the
work: decide, investigate, set up. Routes do not change, and each old page is a child of one entry:

| Entry | Section | Children |
|---|---|---|
| Overview | | |
| Fixes | | To review, Shipped |
| Agent health | | Issues, Tasks, Self-corrections, Hallucinations (`hallucinationDetection`), Sentiment analysis (`sentimentAnalysis`) |
| Traces | Investigate | |
| Agents (`agentsPages`) | Investigate | All agents, MCP servers |
| Intents | Investigate | All intents, Flows, Map |
| Dashboards | Investigate | All dashboards, Explore, Alerts |
| Evals (`evals`) | Set up | All evals, Datasets, Sandboxes |
| Catalog | Set up | Tools, Skills, Prompts, Models, Test a search, Search quality, Adaptive ranking, then the edition's setup pages (Cloud: Embeddings, Tool Picker) |
| Settings | Set up | |

The footer has Ask Ratel (`agents`) and Connect. Improvements is gone, Ship is Shipped, Quality is
Search quality, MCP is Connect and Agent is Ask Ratel. Breadcrumbs name the new parent. The budget
of 14 and 17 items below is for the rail without the flag.

Monitor has these items, in this order: Overview, Dashboards, Explore, Agent health, Traces,
Alerts. `/dashboards` is its own item, not Overview's. Scorers has no item and no list
page: a scorer is picked, created and edited in place, with the scorer picker and its Panel, where it is used.

| Item | Answers | Contains |
|---|---|---|
| Dashboards | What do I check every day? | The project's dashboards |
| Explore | What does this number say? | One query and its chart |
| Alerts | Tell me when it is not | Rules, their state and history |

## Layout

- **Inverted-L frame:** sidebar (240 px, 48 collapsed, a drawer on phones) and a 48 px page
  header; no top bar. The sidebar is the switcher and search, the scrolling list, then a footer
  pinned at the bottom: MCP, the analysis line and the account.
- **Grid:** 4 px. Page padding 24 px (32 px from `lg`); 24 px under the header; 32 px between
  sections, 16 px inside, 8 px between related controls. `PageBody` keeps 96 px (`pb-24`) at the
  bottom, so the agent pill never covers the last rows.
- **Width:** reading and form pages cap at 1200 px; tables, traces and maps run full width.
- **Density:** table rows 40 px (32 compact) under a 36 px header band; filter controls and fields 32 px; header controls
  28 px (`size="sm"`).
- **Panels:** `rounded-lg`, 16 px inside; 24 px when the panel opens the page.

### Measures

| Item | Value | Where |
|---|---|---|
| Key numbers | Geist Pixel Square 28 px (40 px for the one a page opens on) | `.numeral`, `.numeral-lg`, `StatRow` |
| Page header | 48 px bar, 16 px title, 14 px crumbs | `PageHeader` |
| Field label | 13 px, main text | `Field` |
| Small labels | 12 px, sentence case, Geist | `text-xs` |
| Icons | 14 px beside text, 16 px in the sidebar and icon-only buttons; one 1.15 px stroke | `ratel.css`, `buttonVariants` |
| Table row | 40 px; cells 12 px apart, 16 px from the frame; a 36 px band header | `DataTable` |
| Radii | 4, 6, 8, 10 and 12 px only | `rounded-sm` to `rounded-xl` |
| Panel padding | 16 px, 24 px if the panel opens the page | |
| Shadows | Light theme only: `shadow-card` under a surface, `shadow-control` (a step stronger) under a control | `--ds-shadow-card`, `--ds-shadow-control` |
| Dialog open | 180 ms, no blur | `DialogContent`, `ConfirmDialog` |

## Foundations

Tokens live in `src/styles.css` of this package, on top of [`@ratel/brand`](../brand/README.md),
defined on `:root` so portalled overlays resolve them too.

### Color

Three rules (Gian's revamp, 2026-12): surfaces sit on three clear levels, text is neutral in four
grades, and **green and cream act, coral signals**. A color never decorates: everything else is
neutral, so a color is seen when it shows.

Geist step semantics: 100 to 300 backgrounds, 400 to 600 borders, 700 and 800 solid fills, 900
and 1000 text. Dark surfaces keep a faint forest tint; text grays are neutral. Contrast is on the
card (raised) unless the cell says more.

| Step | Value | Token | Use |
|---|---|---|---|
| background-200 | `#060908` | `bg-rail` | Sidebar |
| background-100 | `#0b0e0d` | `bg-app` | Page |
| gray-100 | `#181c1a` | `bg-raised` | Cards, section surfaces, table frames |
| gray-100 + border | `#181c1a` | `bg-overlay` | Popover, menu, dialog, panel |
| gray-150 | `#202523` | `bg-band` | Table header band, segmented-control track |
| well | `#101412` | `bg-field` | Inputs: a well below the card |
| gray-200 | `#1f2421` | `bg-hover` | Row and item hover |
| gray-300 | `#252a28` | `bg-selected` | Selected row, active item |
| gray-400 | `#3a423d` | `bg-segment` | The selected segment of a segmented control |
| gray-400 | `#303331` | `border-line` | Default hairline (1.35:1) |
| gray-500 | `#363a37` | `border-line-strong` | Field borders, hover borders (1.5:1) |
| gray-600 | `#555a57` | `border-line-active` | Pressed, dragged (2.45:1) |
| gray-700 | `#8c918d` | `text-fg-faint` | Hints, placeholders, disabled (5.4:1, 4.6 on selected) |
| gray-800 | `#9ba09c` | `text-fg-subtle` | Labels, meta, axis labels, timestamps (6.5:1) |
| gray-900 | `#b7bbb7` | `text-fg-muted` | Secondary text (8.9:1) |
| gray-1000 | `#f0f1ee` | `text-fg` | Primary text (15.2:1) |

Lines are the text color at low strength: about 1.3, 1.6 and 2.2 to 1 on each surface. The hex
values are that result on the card.

| Token | Value | Use | Contrast |
|---|---|---|---|
| `bg-accent` | `#eee3ce` (cream) | Primary button fill: one per screen | `text-accent-fg` `#10201a` 13.3:1 |
| `bg-accent-hover` | `#ddcfb3` | Primary button hover | 11.0:1 |
| `bg-switch-on` | `#ed5126` (coral, both themes) | A checked switch | |
| `bg-switch-thumb-on` | `#ffffff` | Thumb of a checked switch | |
| `bg-accent-mark`, `text-accent-glyph` | `#ed5126` | Signal: a selection mark, a new badge, an icon or dot | 4.8:1 on the card |
| `text-accent-mark`, `text-accent` | `#f36a44` (`--ds-accent-text`) | Orange text: a required asterisk, a signal word | 5.2:1 on the band, 4.8 on selected |
| `bg-accent-subtle` | coral at 12% | Signal chip, selected item tint | |
| `ring-focus` | `#409978` (green) | A field in focus, keyboard focus | 5.0:1 on the card |
| `text-success`, `bg-success-subtle` | `#5dbf82`, 12% | Healthy, passed, applied | 7.6:1 |
| `text-warning`, `bg-warning-subtle` | `#e0ae4f`, 12% | Worth a look, degraded | 8.5:1 |
| `text-danger`, `bg-danger-subtle` | `#f2667a`, 12% | Failed, error, destructive | 5.7:1 |
| `bg-danger` | `#d73246` | Destructive button fill | white text 4.7:1 |
| `text-info`, `bg-info-subtle` | `#8fbcbc`, 12% | Neutral notices | 8.3:1 |
| `bg-scrim` | black at 60% | Behind dialogs | |
| `text-brand-cream` | `#eee3ce` | The badger mark only | |

- Green (light) and cream (dark) act: the primary button, a checkbox, a progress fill. Coral
  signals: a checked switch, a mark on what changed, a new badge. Coral is never the primary
  button.
- Coral is never a status color or a chart series; danger is a rose red, away from coral.
- Status is never color alone: a dot or icon plus a word.
- Numbers stay `text-fg`; a colored mark beside them carries the meaning.
- Semantic names only: no raw hex, no palette utilities (`white`, `black`, `amber-*`). The check
  (`pnpm check:ds-tokens`) reads stylesheets too: a declaration reads a token, never a literal.

#### Light

`[data-theme="light"]` in `styles.css` gives every token a light value. The root layout sets the
attribute from the reader's choice (System, Light or Dark in the account menu); without the
attribute the page is dark. Components do not change: they use the same token names.

The light surfaces are neutral, with no warm tint: a page `#f6f7f6`, white cards, a band
`#f3f4f3` for table headers and white fields. Text is near black in four grades. Evergreen
`#023a2e` is the primary action. Ratel Orange `#f6572c` is the signal mark; orange text uses its
darker step `#ab2800`. Contrast is on the page / card / band / rail / hover.

| Token | Light value | Contrast |
|---|---|---|
| `bg-rail`, `bg-app`, `bg-raised` | `#f1f2f1`, `#f6f7f6`, `#ffffff` | |
| `bg-band`, `bg-field`, `bg-segment` | `#f3f4f3`, `#ffffff`, `#ffffff` | |
| `bg-hover`, `bg-selected` | `#f0f2f0`, `#e8eae8` | |
| `border-line`, `-strong`, `-active` | `#e0e1e1`, `#cecece`, `#a9acaa` | 1.3, 1.6, 2.3:1 on the card |
| `text-fg` | `#151716` | 16.8 / 18.0 / 16.3 / 16.0 / 15.6 |
| `text-fg-muted` | `#434744` | 8.8 / 9.4 / 8.6 / 8.4 / 8.2 |
| `text-fg-subtle` | `#585c59` | 6.3 / 6.8 / 6.2 / 6.0 / 5.9 |
| `text-fg-faint` | `#6b6f6c` | 4.8 / 5.1 / 4.6 / 4.6 / 4.5; 4.2 on selected, so a selected row uses `text-fg-subtle` or more |
| `bg-accent`, `bg-accent-hover` | `#023a2e`, `#0d4d3e` | white text 12.8:1, 9.8:1 |
| `bg-switch-on`, `bg-switch-thumb-on` | `#ed5126`, `#ffffff` | |
| `bg-accent-mark`, `text-accent-glyph` | `#f6572c` | 3.1 / 3.3 (marks only) |
| `text-accent-mark`, `text-accent` | `#ab2800` (`--ds-accent-text`) | 6.4 / 6.9, 5.5 on selected; 4.5 or more on its subtle chip |
| `ring-focus` | `#12805f` | 4.6 / 4.9 / 4.5, 3.9 on selected |
| `text-success`, `-warning`, `-danger`, `-info` | `#17683a`, `#7c4f00`, `#b01c3c`, `#285f60` | 6.0:1 or more on the rail; 4.5 or more on its subtle chip on a selected row |
| `bg-danger` | `#d63045` | white text 4.8:1 |
| `text-brand-cream` | `#023a2e` | the badger mark in Evergreen |

- Orange text is `text-accent-mark` or `text-accent`: both read `--ds-accent-text` (Tailwind's
  `--text-color-*` namespace), so the letters are a readable step of the mark. An icon or a dot
  drawn in `currentColor` uses `text-accent-glyph`, the mark's own orange.
- Charts use a family near the brand (green, ochre, plum, cyan and two grays), with no red, so a
  series never reads as an error. `--ds-chart-mark`, `--ds-chart-mark-faint` and
  `--ds-chart-track` are the grays of a chart: a mark that is not the point, a fainter one, and
  the track under a meter (see Data visualization).
- Shadows and the scrim are neutral black at lower strength (`--ds-shadow-overlay`,
  `--ds-shadow-dialog`; `--ds-scrim` is `rgb(0 0 0 / 0.24)`). A one-off shadow mixes
  `--ds-shadow-ink` toward transparent instead of a raw black, so it follows the theme. A label halo (the intent map) uses `--ds-halo`: black in dark, the page in light.

### Typography

Geist Sans; Geist Mono for ids, code, keys and eyebrows; Geist Pixel Square for key numbers only,
at large whole-pixel sizes (28 and 40 px), where it stays sharp. Words never wear the pixel face:
a value that is not a figure ("Not measured") is quiet `text-base text-fg-subtle`. The web app
serves the face from `public/fonts/` and preloads it (`font-display: optional`), so numbers never
shift on first paint.

| Role | Tailwind | Size / line | Weight |
|---|---|---|---|
| Key number | `numeral` (Geist Pixel Square) | 28 / 32 | 400 |
| Page title | `text-base font-semibold tracking-tight` | 16 / 24 | 600 |
| Crumb | `text-sm` | 14 / 20 | 400 |
| Section heading | `text-sm font-semibold` | 14 / 20 | 600 |
| Copy | `text-sm` | 14 / 20 | 400 |
| UI (rows, nav, controls, field labels) | `text-ui` | 13 / 18 | 400, 500 active and labels |
| Meta, labels | `text-xs` | 12 / 16 | 400, 500 labels |
| Code, ids | `font-mono text-xs` | 12 / 16 | 400 |

Nothing below 12 px, no uppercase eyebrows, tabular figures for numbers, weights 400, 500 and 600
only.

Declared exception: screens in the Micro style (see Declared exceptions) are outside these rules.

### Radius, elevation, layers

| Material | Radius | Elevation | Examples |
|---|---|---|---|
| Mark | 4 px (`rounded-sm`, `rounded-[4px]`) | none | Checkbox, segment item, focus of a link |
| Control | 6 px (`rounded-md`) | `shadow-control` in light on fields and filled buttons | Button, input, select, badge, nav item |
| Surface | 8 px (`rounded-lg`) | 1 px `border-line`, `bg-raised`, `shadow-card` in light | Section, table, stat row, code block |
| Card | 10 px | as a surface | A card at work |
| Floating | 12 px (`rounded-xl`) | `shadow-overlay` only, no border | Popover, menu, select list, dialog |
| Side panel | 16 px (`rounded-2xl`), a declared exception | `shadow-dialog` only, no border | `Panel` |

Five radii only: 4, 6, 8, 10 and 12 px. One declared exception: the side `Panel` is 16 px
(`rounded-2xl`), because it runs the full height of the window and a 12 px corner reads too tight
there. Floating surfaces float by shadow: the shadow's own 1 px ring draws their edge, so they
never have a second border. In dark, `overlay` sits a step lighter than `raised`. Besides them,
two short shadows in the light theme only, none in dark: `shadow-card` under a surface on the page
(a section, a table, a stat row) and `shadow-control`, a step stronger, under a control (a field,
a select, a filled button, a raised segment). Never colored.
z-index scale: `z-sticky` 10, `z-rail` 20, `z-panel` 50, `z-dialog` 60, `z-popover` 65,
`z-toast` 70, `z-tour` 80 (anchored overlays sit above the panels and dialogs they open from). A
Panel that opens from inside a Dialog takes `layer="dialog"`, so it shows above the Dialog.

### Icons

lucide-react, 14 px (`size-3.5`) beside text, in buttons and menu items; 16 px (`size-4`) in the
sidebar and in icon-only buttons (`IconButton` does this). One stroke for every icon: a rule in
`ratel.css` draws 1.15 px on screen at any size (`vector-effect: non-scaling-stroke`), so do not
pass `strokeWidth`. Nav items and icon buttons get one; headings and cells usually do not.
Icon-only buttons have an `aria-label` and a tooltip.

### Motion

| Duration | Use |
|---|---|
| 120 ms | Hover color, press, tab and segment change |
| 140 ms | Popover, menu, select list |
| 180 ms | A dialog opens (`DialogContent`: from 98% size, no blur); its scrim fades in 150 ms |
| 200 ms | Panel, sidebar collapse |
| 220 ms | A card rises into place (`.card-enter`) |

Enter with `ease-enter`, exit faster with `ease-exit`.

## Brand: pixel and dot-matrix

| Where | Use | Primitive |
|---|---|---|
| Empty and first-run states | The 5×5 mark at rest, in `fg-faint` | `EmptyState`, `DotEmblem` |
| A Micro screen's wait | The 5×5 mark, a band of light crossing it; `size="sm"` beside a sentence that waits | `DotLoader` |
| A share next to its number | A row of square pixels beside the number | `DotMeter` |
| A trend under a stat | Columns of pixels per bucket, the latest coral | `DotSpark` |
| Canvases, maps, empty areas | A dot grid at 8 px pitch | `dot-grid`, `dot-grid-fade` |
| Key numbers | The figure in Geist Pixel Square, 28 px | `.numeral`, `StatRow` |
| Status | A dot plus its word | `StatusDot` |
| Identity | The badger mark in the shell | `BadgerMark` |

Dots rest in `line` and `fg-faint`; coral lights only what is current. Never behind text,
tables or forms; aligned to the 4 px grid.

## Components

Built on Base UI where it has the part, styled with the tokens, merged with `cn`
(`@ratel/design-system/cn`) so `className` can override.

| Component | Use it for |
|---|---|
| `Button`, `IconButton` | Actions; one primary per view |
| `Input`, `Textarea`, `Select`, `Autocomplete`, `Checkbox`, `Switch`, `Field` | Forms |
| `Tabs`, `TabNav`, `TabNavSkeleton` | Sections of one page, each a URL; the skeleton draws the same labels, not yet links |
| `SideNav` | Many sections of one area as a vertical list, each a URL (Settings) |
| `SegmentedControl` | Switching views of the same data |
| `Badge`, `StatusDot` | Short metadata and status with a word |
| `Kbd` | Shortcut hints |
| `Tooltip` | Icon-only buttons, truncated values |
| `Popover`, `Menu` | Pickers, filters, row actions |
| `Dialog`, `ConfirmDialog` | Confirmations, forms of 5 fields or fewer |
| `Panel`, `PeekLink` | Inspecting an item without leaving its list |
| `Toaster` | Async results, Undo |
| `Page`, `PageHeader`, `PageBody` | Every page |
| `Section` | A titled group on a page |
| `StatRow`, `Stat` | 2 to 5 key numbers with deltas |
| `DataTable` | Every list of records |
| `Tree` | A hierarchy |
| `FilterBar`, `FilterChip`, `SearchInput` | Filtering a list |
| `EmptyState` | No data, no match, not set up |
| `Skeleton`, `TextPlaceholder`, `Spinner` | Loading; `TextPlaceholder` sits inside text (a title, a crumb); a spinner only inside a pending button |
| `Callout` | One important notice per page at most |
| `Disclosure` | Detail on demand |
| `Steps` | An ordered sequence: done, next, waiting, running, skipped or needing a change; `compact` for a stepper beside a page or a checklist in a card |
| `CodeBlock`, `CopyButton`, `KeyReveal` | Snippets, API keys shown once |
| `ScrollArea` | A row that must not wrap: it scrolls sideways, and an edge fades while there is more past it |
| `ShareBar` | A share of a whole as one stacked bar |
| `DotEmblem`, `DotLoader`, `DotMeter`, `DotSpark` | The brand marks |

### How the components look

- **Button.** `primary` is Evergreen in light and cream in dark (text contrast 12.6:1 and over
  13:1), once per view. `secondary` is raised with a strong line, `ghost` is text. `danger` is red
  with white text (`on-danger`). A press shrinks the button to 98%; disabled is faint text on a
  flat gray (a secondary loses its fill), never a faded color, and a loading button keeps its
  color. Icons are 14 px beside a label, 16 px alone.
- **Fields, search, select.** `bg-field` (white in light), a `line-strong` border, `shadow-control`
  in light. Focus turns the border green with a 3 px green halo (`ring-3 ring-focus/15`); an error
  turns it red; disabled fades to half. Height 32 px. A `Field` label is 13 px in main text.
- **SegmentedControl.** No frame: a gray strip (`selected` at 60%) with the chosen item raised on
  `segment` (white with a shadow in light); it scrolls sideways when narrow. `LinkSwitch`, `WindowSwitch`, `ReasonBars` and `GroupDonut` share it.
- **Switch and Checkbox.** On is coral (`switch-on`) in both themes, with a white thumb or check.
  Off is a white thumb on gray (`chart-mark`); an empty checkbox is `field` with a `chart-mark`
  border.
- **Badge and StatusDot.** The neutral badge has no frame (`selected` fill at 60%), nor has `Kbd`; tones use their subtle
  fill. Both sit on the text's middle (`align-middle`).
- **DataTable.** Its own object: `rounded-lg` frame, `raised` surface, `shadow-card` in light, a
  36 px `band` header, 40 px rows, cells 12 px apart and 16 px from the frame, numbers
  right-aligned and tabular. Below 1280 px, extra columns scroll inside the frame. Inside another
  surface (a card, a panel, a dialog) it loses its frame (`ratel.css`). Pages never wrap it in
  another frame. A bordered box on the page takes the card's surface unless it names its own.
- **Entity names.** `ToolPin`, `TaskPin` and `IntentPin` are plain text links, underlined on hover:
  no frame, no icon. A tool name is mono at 12 px; another kind (a skill) keeps its icon; a task
  keeps its color square; a tool the catalog lost reads quieter (`fg-subtle`). The three busiest
  tasks wear `chart-1`, `chart-2` and `chart-3`, in that order; the others are neutral.
- **Menu, select list, popover, dialog, toast, tooltip, panel.** Shadow only, no border:
  `rounded-xl` (a panel `rounded-2xl`, a tooltip `rounded-md`). Dividers run the full width. A
  shortcut in a menu is quiet text, not a key cap.
- **StatRow.** White tiles in one `rounded-lg` frame with `shadow-card` in light; label 12 px; figure as `numeral` (a digit
  before any letter); words as quiet text; `compact` inside a Panel (no card, the trend beside the
  number).
- **PageHeader.** A 48 px bar: crumbs 14 px, title 16 px semibold, description 13 px subtle,
  actions at 28 px (`size="sm"`).

### Overlays: which one

| Need | Use | Never |
|---|---|---|
| A row's detail, then back | **Panel** from the right, `?peek=<id>`, `j`/`k` to move | A centered modal |
| Longer than a screen, or worth sharing | A **page** | An endless panel |
| Confirm something irreversible | **Dialog**: the consequence in one sentence, a danger button named after the action | Nested dialogs |
| Short create or edit form | **Dialog**, Enter submits | Long forms |
| Add to a page that a person arranges | **Dialog** with every item, added or to add | A Panel beside the page |
| Pick a value, filter, row action | **Popover** or **Menu** | A dialog |
| Explain an icon, show a truncated value | **Tooltip** | Essential information |
| Result of an action | **Toast**, Undo when reversible | A confirmation dialog for a reversible save |

## Patterns

**Page anatomy.** PageHeader, at most one Callout, the answer (StatRow or the primary list),
then drill-downs.

**Arrangeable pages.** Only Overview. A page that a person arranges has two modes, and a reload is
view mode. View mode is content only: a widget has no title bar, border or control, also on hover. A
heading for screen readers names it, its content links to the page behind it, and the gap between
widgets is clear. `Edit` in the header starts edit mode, which is state of the page and not in its
address. An edit bar over the header has `Undo` and `History` (icons), `Reset`, `Add widget` and `Done` (the primary); below `sm`, `Add widget` is its icon. Each widget
shows its border, whose width is always reserved, and a toolbar that floats over its top edge: its
name, the menu with the steps for the keyboard, and Remove. No content moves between the modes. A
widget's body takes no press in edit mode: a mouse drags the whole widget, a finger its name, and the
corner resizes. The corner mark is always shown in edit mode, 44 px for a finger; it takes the focus, and an arrow key resizes one step and announces the new place. A held widget follows the pointer, lifted (`shadow-overlay`, 85% opacity), over a dashed
placeholder at its landing place. Remove is at once, with Undo in the toast. `Add widget` is a Dialog with every widget.
`Undo` takes back the latest change, and the toast's Undo is the same action. `History` is a Dialog with the
last changes, what, who, where and when, and Restore on each. A layout that changed in another place is
shown, never overwritten, and a toast says so. Focus goes from Edit to Done and back, from Remove to the next widget or Add widget, and from the
dialog to Add widget, and the page scrolls to a widget that was added out of view. Escape is Done when
no layer, drag or text field takes it. Below `lg`, one column in reading order: add, remove and reset only. Without the
right to edit there is no Edit.

**Widgets.** A widget's body fills it with no frame of its own, keeps the lines between numbers or
rows, scrolls inside, and is whole at the widget's minimum size.

**Lists.** FilterBar above, DataTable below; a row click or `Enter` opens the Panel; bulk actions
in a bar at the bottom.

**Numbers.** Labels `text-ui text-fg-muted`, figures `numeral` (the pixel face, 28 px), words in
a number's place as quiet text, deltas signed with an arrow and colored only when the direction
is good or bad. Abbreviated in
stats with the suffix attached ("12.4K"), exact in tables. Counts in digits ("8 tools"); a unit
after a non-breaking space ("12 ms"). Money in whole amounts or cents, one or the other per view.

**Time.** Relative in lists with the absolute time in a tooltip, absolute in detail views; one
shared time-window control.

**Empty states.** In place of the data: a 20 px icon, a one-line title, one sentence, one
primary action, an optional docs link. An empty widget (`home/focused/WidgetEmpty`) is still and
never a `Skeleton`: a gray picture or an icon, why it is empty, and what fills it. A failed read is red.

**Loading.** `Skeleton` for sections, `Button` with `loading` for actions. A page's skeleton draws
the page's real header (its crumbs, title, description and tab row, the same constants the page
uses) and a `TextPlaceholder` only where the words are data (a fix's name, a share), so the header
holds still from the first frame to the last. A crumb without `href` reads as plain text: a
skeleton's, before the page knows its project. A skeleton draws tabs with `TabNavSkeleton`, and a
tab's count that is empty or still streaming takes no gap. A clicked tab, side-nav item or rail
link takes the selection at once, while its page loads (`link-selection.ts`, `LinkPending`);
`aria-current` moves when the page lands.

**Errors.** A failing section shows a `Callout` in its own place; the rest of the page stays
usable.

**Forms.** Every control sits in a `Field`, which owns its label and its error.

**Destructive actions.** Deleting something that cannot come back asks for its name in a
`ConfirmDialog`. Anything that can come back happens at once, with Undo in the toast.

**Identifiers.** Mono, truncated in the middle, click to copy.

## Content and copy

- A button names what it does ("Create API key").
- **No em dashes** in copy, labels, tooltips, comments or docs.
- The nouns and the Glossary below are the vocabulary; a new term is added here first.

### The product's nouns

Intents, then Tasks, then Issues and Self-corrections, then Fixes: one word per concept.

| Noun | Means | Icon | Lives in |
|---|---|---|---|
| **Ask** | One thing a person asked (one turn) | | everywhere |
| **Conversation** | A person's asks in one session | `MessagesSquare` | Flows |
| **Intent** | Asks that want the same thing, named in plain words | `MessageSquareText` | Intents |
| **Flow** | What people want next, ask after ask | `Waypoints` | Intents › Flows |
| **Task** | The tools your agent runs for an ask, in order | `ListChecks` | Agent health › Tasks |
| **Steps** | A task's tools in order | `Footprints` | A task's page, an intent's panel |
| **Tool**, **Skill** | What the agent can call | `Wrench`, `BookOpen` | Catalog |
| **Issue** | Something going wrong, with numbers and a fix | `CircleAlert` | Agent health |
| **Self-correction** | The agent retried, switched tools, gave up or apologized | `RotateCcw` | Self-corrections |
| **Fix** | A concrete change that resolves an issue | `Hammer` | Improvements › Fixes |
| **Alert** | A metric with a threshold that sends a message when it fires and when it recovers | `Bell` | Alerts |
| **Scorer** | A check, or a question a model answers, that gives each matching trace one score | | Picked where it is used (dashboards, alerts, a task's scoring, an eval) |
| **Dataset** | The inputs that an eval runs: rows that you keep, or a query of your traces | `Table2` | Datasets |
| **Eval** | A dataset run on a runtime (a sandbox) and scored by scorers | `FlaskConical` | Evals |
| **Run** | One run of an eval: the rows it froze, its variants and trials, its score | | An eval's page |
| **Baseline** | The run of an eval that the other runs compare with | | An eval's page |

An intent opens onto **What they ask for**, then **Ways people ask it**. Nouns appear as pins,
plain text links to their page, and every page links to its neighbours.

### Glossary

| Internal term | UI term |
|---|---|
| Judge, model judge, classifier verdict | "Judged", never the engine name |
| Invoked, seen in traces | "Seen it run" |
| BM25 / embeddings ranking | "Keyword match" / "Semantic match" |
| Arm (served / shadow) | "Variant" (current / comparison) |
| Eval experiment, suite run | "Run" (of an eval) |
| Eval case | "Row" of a dataset ("Save as eval case" keeps its name) |
| Matrix combination | "Variant" of a run |
| Shadow ranking, calibration | "Experiment", "comparison" |
| Jaccard@k, overlap / top-1 agreement | "Agreement" / "Same first pick" |
| Recall@k, nDCG, MRR | Behind "Details" only |
| Cluster (intent graph) | "Ask group" on Adaptive ranking only |
| Intent graph | "Intent map" (the picture), "intents" (the concept) |
| `invoke_start`, `invoke_end`, `invoke_error` | "Tool call started / finished / failed" |
| `search`, `skill_search`, `gateway_search` | "Search" |
| `index_churn`, `skill_churn` / `events_dropped` | "Catalog changed" / "Events dropped" |
| Runtime events, facts lane | "SDK events" |
| Trace (root) | "Run" in lists, "Trace" in detail |
| `runFailed` (root span error, reported failure, or failed last step: the latest model call or tool call) | "Failed run": its last step failed. A step it recovered from does not count. The Overview, Traces (and its Failed filter), Agent health and the MCP operations count with this one rule |
| Query intent, ask group on Intents, topic | "Intent" |
| Intent engine level 1 / level 0 / level 2 | "What they ask for" / "Ways people ask it" / not shown |
| Multi-intent frame | "Also wanted in the same ask" |
| Per-intent tool pattern | "Step by step" |
| Workflow, tool exploration, tool craft | "Task", its tools "Steps" |
| Craft proposal, match-quality proposal, suggestion | "Fix" |
| Signal, problem | "Issue" |
| Retry, switch, give-up, repeated ask, apology | "Self-correction" ("Retried", "Gave up", ...) |
| Backtest, retrieval replay | "Replay" |
| Playground | "Test a search" |

## Data visualization

A headline is a stat, a trend is a line or bars, a share is a `ShareBar`. No pies.

| Slot | `chart-1` | `chart-2` | `chart-3` | `chart-4` | `chart-5` | `chart-6` |
|---|---|---|---|---|---|---|
| Hue | green | ochre | plum | cyan | gray | light gray |
| Value | `#35ad86` | `#c28a26` | `#a5588a` | `#14a0b8` | `#6f7a74` | `#b4b8b4` |
| Light | `#12805f` | `#b97a10` | `#7f4a86` | `#1797ab` | `#7d827f` | `#4d524f` |

A family near the brand, with no red, so a series never reads as an error. The grays of a chart
are tokens too: `chart-mark` (a mark that is not the point: `#646f69` dark, `#979b98` light),
`chart-mark-faint` and `chart-track` (the band). The context sources (skills, tools, history,
memory, user input) are `#ea4e23`, `#934f00`, `#886de9`, `#197cb3`, `#239452` in light.

- Slots in order, never cycled; a seventh series is "Other"; color follows the entity.
- Tool families (tool journey, step flow) have their own eight slots, `--ds-family-1` to
  `--ds-family-8`; they are identity hues, never series and never status.
- The older screens keep five identity hues of their own: `brand-green`, `muted-teal`, `amber`,
  `violet` and `steel` (experiment arms, event kinds, health tiles). They are not status colors.
  In light, each clears 3:1 on the page, raised and rail surfaces.
- A few one-off tokens keep the older screens' exact dark colors: `on-cream` (`#111113`, text on
  a cream chip), `on-accent-mark` (`#fafafa`, text on a coral fill), `glow-rose` and
  `glow-indigo` (calibration arm glows) and `support-banner`, `support-banner-fg` (the admin
  support card). In light they follow `app`, `accent-fg`, `danger`, `violet` and `warning`.
- Sequential in blue, diverging blue to magenta; status colors are never series.
- 2 px lines, 4 px rounded bar ends, one y-axis.

## Accessibility

WCAG 2.2 AA.

- Every flow works by keyboard. Focus is green in both themes: `ring-focus` on `:focus-visible`
  (3 px on buttons, switches and checkboxes). A text field, search or select turns its border
  `focus` and adds a 3 px halo (`ring-focus/15`).
- Hit targets at least 24 px, 44 px on touch.
- Text contrast at least 4.5:1, large text and marks 3:1 (the color table above is measured
  against `bg-app`).
- Icon-only buttons have an `aria-label`. Decorative icons are `aria-hidden`.
- One `h1` per page (the PageHeader title), headings in order, landmarks, a skip link.
- Async results announce through `aria-live="polite"` (Toast does this).
- Status never relies on color alone.
- `prefers-reduced-motion` turns transitions off (`usePrefersReducedMotion`).
- Inputs never block paste; mobile inputs are 16 px so iOS does not zoom.

## Performance

- Server components by default; client components only where there is interaction.
- Lists over 200 rows are virtualized or paged.
- Heavy visualizations (d3) are imported inside the client effect, never in the server bundle.
- Skeleton dimensions match the final layout, so nothing shifts when data lands.
- Mutations update the UI optimistically and reconcile with the server.

## Pull request checklist for UI changes

- [ ] Design-system primitives and semantic tokens only.
- [ ] Principles 1 to 6 hold, and rules 9, 10 and 11; Accessibility and Performance met.
- [ ] Measures match the table in Layout: 40 px rows with a band header, a 48 px header, 14 px
      icons beside text, radii of 4 to 12 px, figures in `numeral`.
- [ ] Checked in the gallery (`/design`) in light and dark when a primitive changed.
- [ ] Screenshots of the empty and dense state, desktop and phone width.

## Declared exceptions

**The side panel's radius.** `Panel` is 16 px (`rounded-2xl`), outside the five radii (see Radius,
elevation, layers).

**The Micro style** is the look of the screens the Cloud app built before this design system, named
after its small mono type. Its palette is `forest`, `cream`, `canvas`, `base-deep`, `warm-muted` and
`indigo-300`. A Micro screen is identical to the Cloud app's, except for its name where this document renames it
and its loader (`DotLoader`).
It is still built from this package's components, with its look passed through variants and
`className`. No new screen uses it.

| Screen | Status |
|---|---|
| Error pages, trace comparison | Here |
| Experiment detail, mismatches, selection (`/calibration/...`) | To port |

| Rule set aside | What a Micro screen does |
|---|---|
| Coral marks the primary action and selection | The primary action and the selected method are filled with `fg`; the selected tab and filter are violet (`indigo-300`) |
| No uppercase, nothing below 12 px | Uppercase mono micro-labels, text from 9 px |
| Mono is for ids, code and keys | Counts, scores and meta are mono |
| Page anatomy, surfaces, radii | Its own title, cards with 16 px corners, its own tabs and filter chips |
| Glossary | Engine words as the Cloud app says them: BM25, Embeddings, Hybrid, Served, Shadow |

Variants for Micro screens, not for ordinary pages:

| Component | Addition |
|---|---|
| `Button` | `variant="outline"` |
| `SegmentedControl` | `disabled` and `title` on an option |
| `Tooltip` | `className` |

`src/ratel.css` holds its palette mapping and global classes.

## Where things live

| What | Where |
|---|---|
| Palette, fonts, logo assets | `packages/brand` |
| Semantic tokens | `packages/design-system/src/styles.css` |
| Primitives | `packages/design-system/src/components/` |
| Noun pins and icons, task colors | `packages/design-system/src/components/entity.tsx`, `task-colors.ts` |
| Console shell | `src/app/(console)/layout.tsx` |
| Component gallery (dev only) | `web/src/app/(console)/design/`, at `/design` |
