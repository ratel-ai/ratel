# Ratel design language

Every UI change in the platform, in both editions, follows this document and is built from
`@ratel/design-system` and its tokens. Where older code disagrees, the code changes.

## Character

- **Sentence case everywhere**, buttons and titles included.
- **Coral is the accent** and the brand. Green marks keyboard focus.
- **Dark first.** Dark is the default. Light is a second set of values for the same semantic
  tokens, built from the brand palette (see Color).
- **Pixel and dot-matrix are the signature** (see Brand).

## Principles

1. **Content first, chrome recedes.** Never a card in a card.
2. **One question per page**, answered above the fold; everything else is a drill-down.
3. **Plain language over engine names.** No engine names, metrics, snake_case types or formulas
   on default views; they go behind "Details" (see Glossary).
4. **Show, don't explain.** At most one sentence under a title.
5. **Color is meaning.** Primary actions use cream or evergreen. Coral marks selection.
6. **No page ships with only its happy path.** The first visit, the busy day and the failure
   are designed too.
7. **Everything is a URL.** A copied link reopens the same view, panel and window.
8. **Keyboard first.** ⌘K, `[` for the sidebar, `g` to jump, `j`/`k`, `Enter`, `Esc`.
9. **Motion only shows where something went.**
10. **One way to do each thing.** A page that needs a variant grows the primitive, never forks it.

## Information architecture

The project menu starts with Overview, Improvements and Agent Health. The next two sections are Investigate and Set up.
The menu shows only the pages that the edition and its feature switches permit. MCP stays in the footer.
The project agent, settings and edition controls stay available.

| Section | Item | Pages |
|---|---|---|
| Project | Overview | Project summary |
| Project | Improvements | Need you, Shipped |
| Project | Agent Health | Current issues |
| Investigate | Traces | Trace list |
| Investigate | Systems | All Systems, Agents, Workflows, MCP Servers |
| Investigate | Intents | All intents, Flows, Map |
| Investigate | Insights | Tasks, Self-corrections, Hallucinations, Sentiment |
| Investigate | Dashboards | List, Explore |
| Set up | Evals | Suites, Sandboxes, Datasets |
| Set up | Monitoring | Scorers, Alerts |
| Set up | Context | Prompts, Tools & Skills, Models |

Tools & Skills has three tabs. They show Tools, Skills and Adaptive Ranking.
Scorers shows each scorer's use in dashboard widgets, alerts and tasks. It opens the same creation panel as the scorer picker.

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

`[data-theme="light"]` in `styles.css` gives every token a light value. The root layout sets the
attribute from the reader's choice (System, Light or Dark in the account menu); without the
attribute the page is dark. Components do not change: they use the same token names.

| Utility | Dark | Light |
|---|---|---|
| `bg-rail` | `#080a09` | `#eff0ef` |
| `bg-app` | `#0b0e0d` | `#f6f7f6` |
| `bg-raised` | `#181c1a` | `#ffffff` |
| `bg-overlay` | `#1e2321` | `#ffffff` |
| `bg-field` | `oklch(0.185 0.006 168)` | `#ffffff` |
| `bg-band` | `#202523` | `#f3f4f3` |
| `bg-hover` | `#232927` | `#eeefee` |
| `bg-selected` | `#2b322e` | `#e2e4e2` |
| `bg-segment` | `#3a423d` | `#ffffff` |
| `text-fg` | `#f0f1ee` | `#151716` |
| `text-fg-muted` | `#b7bbb7` | `#434744` |
| `text-fg-subtle` | `#aaafab` | `#585c59` |
| `text-fg-faint` | `#a8adaa` | `#606460` |
| `bg-accent` | `#eee3ce` | `#023a2e` |
| `bg-accent-hover` | `#f8f0e0` | `#0b4a3b` |
| `text-accent-fg` | `#10201a` | `#fbf8f1` |
| `bg-accent-mark` | `#ed5126` | `#ed5126` |
| `text-on-accent-mark` | `#101311` | `#101311` |
| `text-accent-mark` | `#ff916f` | `#b0360d` |
| `ring-focus` | `#5dbf82` | `#12805f` |
| `text-success` | `#5dbf82` | `#17683a` |
| `text-warning` | `#e0ae4f` | `#7c4f00` |
| `text-danger` | `#ff8b99` | `#b01c3c` |
| `text-info` | `#8fbcbc` | `#285f60` |
| `bg-danger-fill` | `#b3263c` | `#b3263c` |
| `text-on-danger` | `#ffffff` | `#ffffff` |
| `text-look` | `#eba485` | `#9a4729` |
| `--ds-look-icon` | `#f0b096` | `#9a4729` |
| `--ds-look-top` | `#4a2e24` | `#f8e3da` |
| `--ds-look-left` | `#39241c` | `#edcdbf` |
| `--ds-look-right` | `#2b1b15` | `#dfb5a3` |

The `look` tokens are clay: a system that needs a look on the Overview map (see Declared exceptions).
Its block has a top, a left and a right face. No other screen uses clay.
Use `text-accent` or `text-accent-mark` for letters. Use `text-accent-glyph` for coral icons.
Use `bg-on` for checked controls. Use `bg-mark-track`, `bg-mark-faint` and `bg-mark` for chart marks.
Use `border-line`, `border-line-strong` and `border-line-active` for borders. Their opacity varies by theme.

### Papers

A paper is the ground of the message of a card. It says what type of card it is. The six papers are
the same in both themes. The values are in `src/components/paper.ts`, and `paperStyle` gives the
semantic tokens their values on a paper, so a button, a text or a focus ring needs no variant.

Papers are part of the `deck` look of the cards, which the switch `cardDeck` turns on. Until the
switch is on for every organization, the cards are in the `plain` look without it:

| Part | `plain` (the switch is off) | `deck` (the switch is on) |
|---|---|---|
| Ground of the message | The surface of the card, with a thin divider to the evidence | A paper |
| First line of a card of the agent | "Ratel agent" and the age. Under it, the topic with a dot in the color of the severity | A pictogram, the type and the subject, then the severity and the age |
| Picture of the data | None. A card in one column has a small line of its evidence | A band in the message |
| Edges of a pile | Plain, 10 px lower each | In the color of their paper, 12 px lower each |
| Body of the evidence | In the middle of its room | At the top of its room |
| Setup card, welcome card | The badger on an evergreen strip (`BadgerStrip`) | The engraved landscape of the hour, on the paper |
| Height of the setup cards | The height of the content | One height |
| "All quiet" | One row with the badger on a strip | The sleeping badger on the page, as tall as the deck |

The rest of this document describes the `deck` look where the two differ. The focus rings and the
shadows are the same in both. A component reads the look with `useCardLook`
(`web/src/components/console/agent/CardLook.tsx`), never the switch.

| Paper | Color | Meaning | Cards |
|---|---|---|---|
| `coral` | `#ee5a2f` | Something is wrong now | An alert of a medium, high or critical severity. An update of a high or critical severity |
| `teal` | `#7fa6a4` | What a person watches | An alert of a low severity or for information. A dashboard, a scorer, an update with a chart |
| `indigo` | `#1a1160` | A change of the agent itself | A fix, a prompt, a model, a skill, the memory, a routine, the catalog |
| `evergreen` | `#03382d` | A change of the code | A code change, a fix for a coding agent. The setup before the first run |
| `cream` | `#ece2cf` | A question for a person, or an answer | A decision, an answer. The setup after the first run |
| `night` | `#0f1312` | Nothing to do | An update |

- **Where.** Only on the message half of a card, on the edges of a pile, and on the full front and back
  of a card of the deck (Deck card). A mini card and a note at
  the edge of the window have the color as their dot. No other part of a screen uses a paper color.
- The evidence half stays on the neutral surface.
- The type always has a word and a pictogram too (`Pictogram`, 5×5 pixels). A color is never its only
  sign.
- Each text on a paper has a contrast of 4.5:1 or more, and each mark and the focus ring 3:1 or more
  (`test/paper.test.ts`). Coral on teal has less: a line there has a thin edge of ink.
- An edge or a dot on `night` paper is a step lighter in the dark theme (`paperEdge`), because the
  page has almost the same color.
- A text field on a paper is a light field with dark words. Its focus is the ring of the buttons: its
  border can have the color of the field.

### Typography

Geist Sans; Geist Mono for ids, code and keys; Geist Pixel Square for brand moments.

| Role | Tailwind | Size / line | Weight |
|---|---|---|---|
| Page title | `text-base font-semibold tracking-tight` | 16 / 24 | 600 |
| Stat value | `numeral` | 28 / 32 | 400 |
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
| Floating | 10 px (`rounded-xl`) | `shadow-overlay` | Popover, menu, dialog, panel |
| Split card | 20 px (`surface-split`) | a hairline and one shadow | `SplitCard`, an edge of a pile, the row of an empty pile |
| Fullscreen | 12 px (`rounded-2xl`) | `shadow-dialog` | Command menu, large dialog |

Light cards and controls use subtle shadows. Dark cards use borders.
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
| 180 ms | Dialog entrance |
| 200 ms | Panel, sidebar collapse |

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
| The type of a card | A sign of 5×5 square pixels beside its word | `Pictogram` |
| Identity | The badger mark in the shell | `BadgerMark` |

Dots rest in `mark-track` and `mark-faint`; coral lights only what is current. Never behind text,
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
| `SplitCard` | A card that asks something: the message beside its evidence (see The split card) |
| `Callout` | One important notice per page at most |
| `Disclosure` | Detail on demand |
| `Steps` | An ordered sequence: done, next, waiting, running, skipped or needing a change; `compact` for a stepper beside a page or a checklist in a card |
| `CodeBlock`, `CopyButton`, `KeyReveal` | Snippets, API keys shown once |
| `ScrollArea` | A row that must not wrap: it scrolls sideways, and an edge fades while there is more past it |
| `ShareBar` | A share of a whole as one stacked bar |
| `DotEmblem`, `DotLoader`, `DotMeter`, `DotSpark`, `Pictogram` | The brand marks |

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

**The split card.** `SplitCard` is one card that asks a person something. The message is on the left,
on its paper (see Papers). The real evidence is on the right, on the neutral surface.

- One idea per card: a first line, a picture when the card has one, a title of at most two lines, one
  or two sentences, then one row of actions. The primary action is last. No box inside the card.
- The first line has the pictogram, the type in medium weight and the subject in a quiet color. At its
  end: a high or critical severity as a word, the state, the age and the menu. Where the room is
  short, the subject is cut first. On a phone, a severity or a state takes the place of the age.
- The keyboard and a screen reader go message, actions, evidence, at each width.
- Two columns from 870 px of its own width. Below that: message, actions, evidence, and a tall
  evidence opens with "Show the evidence". `compact` (the floating agent) has one column, with its
  picture or a small `preview` of the evidence over the actions. A button opens the evidence there.
- With `cardDeck`, the floating agent has the print of the deck card in a wide form (`HudCard`, in the
  console): the picture at the left, 208 px wide, and the words at the right. Open, the picture is
  at the top, 250 px high, and the evidence stands under the words, on the paper. The first line and
  the actions keep their places while the rest scrolls. Under 480 px the picture is over the words.
  Up to four papers show over the front card, 8 px apart, and as thin edges over the closed pill.
- When the evidence is the task itself (a form, a choice, a code to copy), it never folds
  (`foldable={false}`).
- A card with no evidence is one narrow column (`SPLIT_CARD_NARROW`), never an empty half.

**Piles.** Behind the front card, the edges of two more cards show, 12 px lower each, over the full
width and in the color of their paper. Each edge lies in the shadow of the card over it, so two edges
of one color stay two. When the deck moves, the card itself comes up, with its two halves.

**Deck card.** With the look `deck`, the cards of the agent on the Overview are tall sheets of paper
(`DeckCard`, 408 × 580). The message is the full card, and the evidence lies beside it on the page.

- A card scales as a print does: each size in it is a share of its width (`--card-u`). At 1440 × 900 it
  has the size of the drawing. Under a deck of 900 px the evidence goes under the card.
- The picture fills the card. The words measure themselves and give it the rest of the room. When the
  words take more than 60% of the card, the text gets fewer lines.
- The pile shows five cards, each a little turned and lower: a real pile is never straight. The front
  card gives a light in the color of its paper to the page, with a grain so that no step shows.
- A card lies flat until a person touches it. It rises when it moves, and its shadow goes far and soft.
- The next card goes out to the side and under the pile. A throw follows the hand, with its speed. A
  short drag comes back. A vertical swipe scrolls the page. A drag never starts on a button.
- Accept sets a round seal with the word and the date, and only after the server said yes. Then the
  card flies to the count of the finished cards. All of it takes 1.2 s, and the next card is ready.
- "Spread out" lays at most 12 cards on an arc. The one under the pointer or with the focus stands up.
- The pictogram turns the card over: a rosette in a woven border, why the card is here, and at most
  three facts. A card with no reason and no facts has no back.
- A mouse tilts the front card by 4° at most. Touch, a flight and reduced motion do not.
- With reduced motion each change is a cross-fade of 150 ms.
- A movement is a spring that keeps its speed, so a person can change their mind in the middle
  (`web/src/lib/views/home/deck/spring.ts`). At rest nothing runs, and CSS alone gives each place.

**Pictures.** A card with data has one picture in its message: a band of 140 px from edge to edge,
between the first line and the title (92 px over the actions in the floating agent). The code draws it
from the data of that card.

| Data | Picture |
|---|---|
| A test of a fix, an eval | A ring with one disc for each case, thin ticks over 40 cases. Over 120 cases, each tick is an equal share of them. A disc with a coral rim passes only with the fix. An outline does not pass. The count is in the middle |
| A chart over time | A range of hills. The front line passes through each reading, from zero |
| An alert | The same hills with the limit as a straight line. What is on the wrong side of it is solid |
| One run | A tunnel. Each step starts at its offset, is as long as its time, and lies one level lower |
| Some runs | One stem for each run, with a disc at the height of its time |
| Anything else | No picture |

- The picture has only what is in the data. No shape can read as data that is not there.
- A time with no reading: the hills go down to the plain. For a rate, a score, or a limit that a value
  must not fall under, that would read as a fall to zero. There the line stops, and a reading alone is
  a dot. A thin quiet line goes straight to the next reading, and so does the ground: the range is one
  shape, and a person sees where there is data.
- With no reading at all, the plain is calm. An alert keeps its limit there: a rate has its true
  height between 0% and 100%.
- The accent colors one thing: the data that matters (the line, a failed run, the slowest step).
- A line swells and tapers. No line has one width from end to end, but for the limit, a stem and a
  step. A short speck is a defect.
- The picture is decoration for a screen reader, and the evidence says the same in words. A large
  figure is on one half only.
- The band has its height from the first frame. What was read later fades in for 200 ms.
- Only a card of the agent has one. No line of it goes behind a word.

**Evidence.** The right half shows what the card talks about, as the page behind it shows it: the
chart, the changed lines and the cases by name, the steps of the run, the scorers. An alert whose
query can give a chart shows its rule, the chart and the limit, whatever else the card holds. Never a
number that the data does not have. A small icon and a title say what it is, a muted fact says when,
and the footer says what Accept does. The body starts at the same height on each card. While it loads,
a `Skeleton` holds the height of the body. A read that fails, or finds nothing, shows the card's own
facts, never an empty chart.

**Evidence in the deck** (the switch `cardDeck`). The evidence stands on the ground of the page beside
a tall card: no box, no icon, no line around it. From 540 px of its own width it fills the height of
its place, and nothing scrolls but Details. Under that it is one column with its own height.

- A title (21/28), one quiet fact, the body, then one sentence (15/23) with the links and Details.
  `Swell`, a thin line that swells in the middle, separates two parts.
- The main number is in the pixel font at 72 px, with its unit smaller and a note of two lines: what
  it is and when, then the change between two readings that the chart shows.
- A chart is a curve through each reading, never over one, and a day has a small mark. The first line
  is coral with a soft area. The others have a chart color and no area.
- Readings with no neighbor, as the hours of an agent with few runs, are needles: a dot on a thin line
  from the limit, or from zero (`chartForm`). A time with no reading is a gap, never a zero.
- An alert has a neutral line, coral on the wrong side of the limit, and the limit in a cream pill.
- What does not fit is counted ("and 12 more"), never cut in silence.

**Setup cards.** The setup of a project is a deck on the Overview, one card in front at a time, under
"Getting started". A disc goes over an arc as the steps are done: a moon before the first run, a sun
after it. Beside it stands the place ("2 of 4"), and a step that was put off has an open mark. Each
card is a `DeckCard` on evergreen paper before the first run and on cream paper after it, with a
landscape of the hour. What the step needs stands on the page beside it, with no box
(`SplitCardStage`). Under it lie the papers of the steps to come. The quiet action is "Not now" and has
an Undo. A form keeps to what the step needs; the rest is behind one line that says how it is now, with
"Change". A help card comes from the side and lands on the card that it helps. The last card says in its
place that the setup is complete. During the setup nothing else asks for the person: no checklist and
no tour.

**Illustrations.** The badger art is for Ratel's own words: a setup card and the empty
deck ("All quiet"). A setup card has an engraved landscape with one badger and one disc, cream before
the first run and coral after it. The step that makes the project is such a card too: it is the first
of the count, and its form stands beside it. In the empty deck the badger sleeps on the page itself. A card of the agent has a
picture of its data, never a badger. One illustration per view, and none beside a chart but for the
first run.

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

**Loading.** `Skeleton` for sections, `Button` with `loading` for actions. A page draws its header
(its crumbs, title, description and tab row) before any read, and a `TextPlaceholder` only where
the words are data (an alert's name, a fix's name), so the header holds still from the first frame
to the last; the skeleton holds the body's place. A crumb without `href` reads as plain text. A skeleton draws tabs with `TabNavSkeleton`, and a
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

## Data visualization

A headline is a stat, a trend is a line or bars, a share is a `ShareBar`. No pies.

| Slot | `chart-1` | `chart-2` | `chart-3` | `chart-4` | `chart-5` | `chart-6` |
|---|---|---|---|---|---|---|
| Hue | pine | coral | cyan | plum | ochre | gray |
| Dark | `#35ad86` | `#ec7448` | `#14a0b8` | `#a5588a` | `#c28a26` | `#b4b8b4` |
| Light | `#12805f` | `#c0502a` | `#1797ab` | `#7f4a86` | `#b97a10` | `#4d524f` |

The three busiest tasks keep slots 1, 5 and 4. All other tasks use neutral marks.

- Slots in order, never cycled; a seventh series is "Other"; color follows the entity.
- Tool families (tool journey, step flow) have their own eight slots, `--ds-family-1` to
  `--ds-family-8`; they are identity hues, never series and never status.
- The older screens keep five identity hues of their own: `brand-green`, `muted-teal`, `amber`,
  `violet` and `steel` (experiment arms, event kinds, health tiles). They are not status colors.
  In light, each clears 3:1 on the page, raised and rail surfaces.
- A few one-off tokens keep the older screens' exact dark colors: `on-cream` (`#111113`, text on
  a cream chip), `on-accent-mark` (`#101311`, text on a coral fill), `glow-rose` and
  `glow-indigo` (calibration arm glows) and `support-banner`, `support-banner-fg` (the admin
  support card). In light they follow `app`, `#101311`, `danger`, `violet` and `warning`.
- Sequential in blue, diverging blue to magenta; status colors are never series.
- 2 px lines, 4 px rounded bar ends, one y-axis.

## Accessibility

WCAG 2.2 AA.

- Every flow works by keyboard. Focus rings use `ring-focus` (2 px, 2 px offset) on
  `:focus-visible`. Text fields are the exception: the caret already says where you are, so their
  border brightens to `fg-subtle` (5.8:1) and nothing coral rings them. On a paper they have the ring.
  An empty shadow is `0 0 #0000`, never `none`: in a list with a ring, `none` takes the ring away.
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

**The Overview map** (`web/src/components/console/topology/iso/`) is a picture of the systems of a
project, and it has its own rules:

| Rule set aside | What the map does |
|---|---|
| Status colors | Clay marks a system that needs a look. `danger` is rose, and coral never marks an error |
| Movement only answers the user | One entrance of 1.75 s, and at most 40 small points that move slowly along the lines |
| 200 ms at most | The turn between the side view and 2D takes 800 ms: one movement of the same objects |
| Flat surfaces | Plates and blocks have side faces and shadows, on a floor with a grid of points in perspective |

With reduced motion, nothing moves. The points stop when the map is not visible. The colors of the
plates, the blocks and the lines are mixes of the neutral tokens (`iso-map.css`).

## Where things live

| What | Where |
|---|---|
| Palette, fonts, logo assets | `packages/brand` |
| Semantic tokens | `packages/design-system/src/styles.css` |
| Primitives | `packages/design-system/src/components/` |
| Noun pins and icons, task colors | `packages/design-system/src/components/entity.tsx`, `task-colors.ts` |
| Console shell | `src/app/(console)/layout.tsx` |
