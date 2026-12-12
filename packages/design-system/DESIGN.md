# Ratel design language

Every UI change in the platform, in both editions, follows this document and is built from
`@ratel/design-system` and its tokens. Where older code disagrees, the code changes.

## Character

- **Sentence case everywhere**, buttons and titles included.
- **Coral is the accent** and the brand. Blue is for charts and info.
- **Dark first.** Dark is the default. Light is a second set of values for the same semantic
  tokens, built from the brand palette (see Color, Light).
- **Pixel and dot-matrix are the signature** (see Brand).

## Principles

1. **Content first, chrome recedes.** Never a card in a card.
2. **One question per page**, answered above the fold; everything else is a drill-down.
3. **Plain language over engine names.** No engine names, metrics, snake_case types or formulas
   on default views; they go behind "Details" (see Glossary).
4. **Show, don't explain.** At most one sentence under a title.
5. **Color is meaning.** The UI is gray; coral marks the primary action, selection and focus.
6. **No page ships with only its happy path.** The first visit, the busy day and the failure
   are designed too.
7. **Everything is a URL.** A copied link reopens the same view, panel and window.
8. **Keyboard first.** ⌘K, `[` for the sidebar, `g` to jump, `j`/`k`, `Enter`, `Esc`.
9. **Motion only shows where something went.**
10. **One way to do each thing.** A page that needs a variant grows the primitive, never forks it.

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

Monitor has these items, in this order: Overview, Dashboards, Explore, Agent health, Traces,
Alerts. `/dashboards` is its own item, not Overview's. Scorers has no item and no list
page: a scorer is picked, created and edited in place, with the scorer picker and its Panel, where it is used.

| Item | Answers | Contains |
|---|---|---|
| Dashboards | What do I check every day? | The project's dashboards |
| Explore | What does this number say? | One query and its chart |
| Alerts | Tell me when it is not | Rules, their state and history |

## Layout

- **Inverted-L frame:** sidebar (240 px, 48 collapsed, a drawer on phones) and a 52 px page
  header; no top bar. The sidebar is the switcher and search, the scrolling list, then a footer
  pinned at the bottom: MCP, the analysis line and the account.
- **Grid:** 4 px. Page padding 24 px (32 px from `lg`); 32 px between sections, 16 px inside, 8 px
  between related controls.
- **Width:** reading and form pages cap at 1200 px; tables, traces and maps run full width.
- **Density:** rows 36 px (32 compact), nav items and controls 32 px (28 small).

## Foundations

Tokens live in `src/styles.css` of this package, on top of [`@ratel/brand`](../brand/README.md),
defined on `:root` so portalled overlays resolve them too.

### Color

Geist step semantics: 100 to 300 backgrounds, 400 to 600 borders, 700 and 800 solid fills, 900
and 1000 text. Grays carry a faint forest tint.

| Step | Value | Token | Use |
|---|---|---|---|
| background-200 | `#060908` | `bg-rail` | Sidebar |
| background-100 | `#0b0e0d` | `bg-app` | Page, inputs |
| gray-100 | `#121614` | `bg-raised` | Section surfaces, table frames |
| gray-100 + border | `#121614` | `bg-overlay` | Popover, menu, dialog, panel |
| gray-200 | `#181c1a` | `bg-hover` | Row and item hover |
| gray-300 | `#1e2321` | `bg-selected` | Selected row, active item |
| gray-400 | `#272b29` | `border-line` | Default hairline |
| gray-500 | `#343937` | `border-line-strong` | Inputs, hover borders |
| gray-600 | `#4c514f` | `border-line-active` | Pressed, dragged |
| gray-700 | `#797d7b` | `text-fg-faint` | Placeholder, disabled (4.65:1, never body copy) |
| gray-800 | `#898d8b` | `text-fg-subtle` | Meta, axis labels, timestamps (5.8:1) |
| gray-900 | `#a9acaa` | `text-fg-muted` | Secondary text (8.5:1) |
| gray-1000 | `#eef1ef` | `text-fg` | Primary text (17:1) |

| Token | Value | Use | Contrast |
|---|---|---|---|
| `bg-accent` | `#c4431f` | Primary button fill | white text 5.0:1 |
| `bg-accent-hover` | `#b83c1a` | Primary button hover | white text 5.7:1 |
| `bg-switch-thumb-on` | `#eef1ef` (`--ds-fg`) | Thumb of a checked switch | |
| `bg-accent-mark`, `text-accent-glyph`, `ring-focus` | `#ed5126` | Focus ring, selection mark, accent icon or dot | 5.4:1 on app |
| `text-accent-mark` | `#ed5126` (`--ds-accent-text`) | Orange text: a link, a required asterisk | 5.4:1 on app |
| `bg-accent-subtle` | coral at 12% | Selected item tint | |
| `text-success`, `bg-success-subtle` | `#5ac576`, 12% | Healthy, passed, applied | 9.0:1 |
| `text-warning`, `bg-warning-subtle` | `#edb345`, 12% | Worth a look, degraded | 10.3:1 |
| `text-danger`, `bg-danger-subtle` | `#f75b6b`, 12% | Failed, error, destructive | 6.2:1 |
| `bg-danger` | `#d73246` | Destructive button fill | white text 4.7:1 |
| `text-info`, `bg-info-subtle` | `#5eaceb`, 12% | Neutral notices | 7.9:1 |
| `bg-scrim` | black at 60% | Behind dialogs | |
| `text-brand-cream` | `#eee3ce` | The badger mark only | |

- Coral is never a status color or a chart series; danger is a rose red, away from coral.
- Status is never color alone: a dot or icon plus a word.
- Numbers stay `text-fg`; a colored mark beside them carries the meaning.
- Semantic names only: no raw hex, no palette utilities (`white`, `black`, `amber-*`).

#### Light

`[data-theme="light"]` in `styles.css` gives every token a light value. The root layout sets the
attribute from the reader's choice (System, Light or Dark in the account menu); without the
attribute the page is dark. Components do not change: they use the same token names.

The light surfaces are neutral and near white: a page `#fafaf9`, white cards, and a light gray rail
`#f2f1ef`. Dust Gray `#d2cfcf` is the base of the lines. The brand palette gives the rest:
Evergreen `#023a2e` is the text. Ratel Orange `#f6572c` is the mark and the accent tint. Orange
text uses its darker step `#ab2800`, so it is readable. Contrast is on the page / raised / rail.

| Token | Light value | Contrast |
|---|---|---|
| `bg-rail`, `bg-app`, `bg-raised` | `#f2f1ef`, `#fafaf9`, `#ffffff` | |
| `bg-hover`, `bg-selected` | `#eae9e6`, `#e3e2df` | |
| `border-line`, `-strong`, `-active` | `#e0dedc`, `#d0cdcc`, `#b3b0ae` | line 1.3:1 on the page and cards, so a white card has an edge |
| `text-fg` | `#023a2e` | 12.2 / 12.8 / 11.3 |
| `text-fg-muted` | `#1e4838` | 9.9 / 10.3 / 9.1 |
| `text-fg-subtle` | `#405f49` | 6.8 / 7.1 / 6.3 |
| `text-fg-faint` | `#586b52` | 5.5 / 5.8 / 5.1, 4.7 on hover |
| `bg-accent`, `bg-accent-hover` | `#d93a01`, `#cd2c00` | white text 4.6:1, 5.3:1 |
| `bg-switch-thumb-on` | `#ffffff` | the checked switch thumb on the accent |
| `bg-accent-mark`, `text-accent-glyph` | `#f6572c` | 3.2 / 3.3 / 2.9, 2.7 / 2.6 on hover / selected (marks only) |
| `text-accent-mark`, `text-accent` | `#ab2800` (`--ds-accent-text`) | 6.6 / 6.9 / 6.1, 5.7 / 5.3 on hover / selected; 4.5 or more on its subtle chip |
| `ring-focus` | `#db3c05` | 4.3 / 4.5 / 4.0 |
| `text-success`, `-warning`, `-danger`, `-info` | `#00671e`, `#7a4900`, `#aa1134`, `#005990` | 6.8:1 or more on the page; 4.5 or more on its subtle chip on a selected row |
| `bg-danger` | `#d63045` | white text 4.8:1 |
| `text-brand-cream` | `#023a2e` | the badger mark in Evergreen |

- Ratel Orange carries white text at 3.3:1 only, so the filled accent is a darker step of it.
- Focus is a step darker than Ratel Orange, so the ring reaches 3:1 on every surface.
- Orange text is `text-accent-mark`: it reads `--ds-accent-text` (Tailwind's `--text-color-*`
  namespace), so in light the letters are darker than the marks. An icon or a dot drawn in
  `currentColor` uses `text-accent-glyph`, the mark's own orange.
- `text-accent` (a link in the fill's tone) reads `--ds-accent-link`: the fill in dark, the orange
  text tone in light, where the fill is under 4.5:1 on the page.
- Chart and context-source colors have their own light steps, checked with the dataviz validator
  against `#f5f5f3`, a step darker than the page (see Data visualization).
- Shadows and the scrim are neutral black at lower strength (`--ds-shadow-overlay`,
  `--ds-shadow-dialog`; `--ds-scrim` is `rgb(0 0 0 / 0.24)`). A one-off shadow mixes
  `--ds-shadow-ink` toward transparent instead of a raw black, so it follows the theme. A label halo (the intent map) uses `--ds-halo`: black in dark, the page in light.

### Typography

Geist Sans; Geist Mono for ids, code and keys; Geist Pixel Square for brand moments.

| Role | Tailwind | Size / line | Weight |
|---|---|---|---|
| Page title | `text-xl font-semibold tracking-tight` | 20 / 28 | 600 |
| Stat value | `text-2xl font-semibold tabular-nums` | 24 / 32 | 600 |
| Section heading | `text-sm font-semibold` | 14 / 20 | 600 |
| Copy | `text-sm` | 14 / 20 | 400 |
| UI (rows, nav, controls) | `text-ui` | 13 / 18 | 400, 500 active |
| Meta, labels | `text-xs` | 12 / 16 | 400, 500 labels |
| Code, ids | `font-mono text-xs` | 12 / 16 | 400 |

Nothing below 12 px, no uppercase eyebrows, tabular figures for numbers, weights 400, 500 and 600
only.

Declared exception: screens in the Micro style (see Declared exceptions) are outside these rules.

### Radius, elevation, layers

| Material | Radius | Elevation | Examples |
|---|---|---|---|
| Control | 6 px (`rounded-md`) | none | Button, input, badge, nav item, row |
| Surface | 8 px (`rounded-lg`) | 1 px `border-line` | Section, table frame, code block |
| Floating | 12 px (`rounded-xl`) | `border-line` + `shadow-overlay` | Popover, menu, dialog, panel |
| Fullscreen | 16 px (`rounded-2xl`) | `shadow-dialog` | Command menu, large dialog |

Shadows only on floating surfaces, never colored.
z-index scale: `z-sticky` 10, `z-rail` 20, `z-panel` 50, `z-dialog` 60, `z-popover` 65,
`z-toast` 70, `z-tour` 80 (anchored overlays sit above the panels and dialogs they open from). A
Panel that opens from inside a Dialog takes `layer="dialog"`, so it shows above the Dialog.

### Icons

lucide-react, 16 px (`size-4`, `strokeWidth={1.5}`), 14 px in dense rows. Nav items and icon
buttons get one; headings and cells usually do not. Icon-only buttons have an `aria-label` and a
tooltip.

### Motion

| Duration | Use |
|---|---|
| 120 ms | Hover color, press |
| 160 ms | Popover, menu, tooltip |
| 200 ms | Panel, dialog, sidebar collapse |

Enter with `ease-enter`, exit faster with `ease-exit`.

## Brand: pixel and dot-matrix

| Where | Use | Primitive |
|---|---|---|
| Empty and first-run states | The 5×5 mark at rest, in `fg-faint` | `EmptyState`, `DotEmblem` |
| A Micro screen's wait | The 5×5 mark, a band of light crossing it; `size="sm"` beside a sentence that waits | `DotLoader` |
| A share next to its number | A row of square pixels beside the number | `DotMeter` |
| A trend under a stat | Columns of pixels per bucket, the latest coral | `DotSpark` |
| Canvases, maps, empty areas | A dot grid at 8 px pitch | `dot-grid`, `dot-grid-fade` |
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

**Numbers.** Labels `text-xs text-fg-subtle`, values `text-2xl font-semibold tabular-nums`,
deltas signed with an arrow and colored only when the direction is good or bad. Abbreviated in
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

An intent opens onto **What they ask for**, then **Ways people ask it**. Nouns appear as pins
with their icon, and every page links to its neighbours.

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
| Hue | blue | aqua | violet | yellow | magenta | green |
| Value | `#3987e5` | `#199e70` | `#9085e9` | `#c98500` | `#d55181` | `#008300` |
| Light | `#3684e2` | `#019668` | `#8377da` | `#b87500` | `#d55181` | `#008300` |

In light, each slot is the same hue darkened to 3.5:1 or more on the page `#fafaf9` (validated on `#f5f5f3`). The context sources (skills,
tools, history, memory, user input) are `#ea4e23`, `#934f00`, `#886de9`, `#197cb3`, `#239452`.
Both sets pass every check of the dataviz validator on that surface.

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

- Every flow works by keyboard. Focus rings use `ring-focus` (2 px, 2 px offset) on
  `:focus-visible`. Text fields are the exception: the caret already says where you are, so their
  border brightens to `fg-subtle` (5.8:1) and nothing coral rings them.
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
- [ ] Principles 2, 3, 6 and 7 hold; Accessibility and Performance met.
- [ ] Screenshots of the empty and dense state, desktop and phone width.

## Declared exceptions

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
