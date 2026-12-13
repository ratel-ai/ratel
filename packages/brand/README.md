# @ratel/brand

Ratel's brand: palette, fonts and logo assets, shared by both editions. UI primitives and
semantic tokens live in [`@ratel/design-system`](../design-system/README.md), which builds on
this package.

## Use

| Export | Contents | For |
|---|---|---|
| `@ratel/brand/theme.css` | Tailwind v4 `@theme`: palette (`--color-*`), data-viz colors (`--color-ctx-*`), font stacks (`--font-pixel` names Geist Pixel Square) | Tailwind apps; `@ratel/design-system/styles.css` imports it |
| `@ratel/brand/tokens.css` | Raw `--ratel-*` variables on `:root` | Stylesheets without Tailwind |
| `@ratel/brand/assets/*` | Fonts and logos | Copying into an app |

```css
@import "tailwindcss";
@import "@ratel/brand/theme.css";
```

## Light palette

The console's light theme (`[data-theme="light"]` in `@ratel/design-system/styles.css`) is built
on near-white neutral surfaces (a page `#fafaf9`, white cards, a light gray rail `#f2f1ef`) and
these brand colors:

| Name | Value | Role in light |
|---|---|---|
| Evergreen | `#023a2e` | Text, the badger mark |
| Ratel Orange | `#f6572c` | Accent mark and tint; darker steps of it are orange text (`#ab2800`), the filled accent and focus |
| Teal | `#7ba0a0` | `--color-teal`, darkened to `#3e6161` for text |
| Dust Gray | `#d2cfcf` | Base of the lines |

The same block gives light values to the brand colors that do not alias to a token (`coral`,
`green`, `indigo-300`, `teal`, `ink`) and to the `--color-ctx-*` data-viz colors.

## Fonts

| Family | File | Role |
|---|---|---|
| Geist, Geist Mono | from the `geist` npm package | body, display and code; the app sets `--font-geist-sans` and `--font-geist-mono` |
| Geist Pixel Square | `assets/fonts/geist-pixel-square.woff2` | pixel accents |

The app declares the pixel face itself: the web app serves a byte copy of the woff2 from
`web/public/fonts/` (a test pins it to this file), declares it in `app/globals.css` with
`font-display: optional` and preloads it in `app/layout.tsx`, so numbers never shift on first
paint. Geist and Geist Mono come from the `geist` package.

The font files in `assets/fonts/` are licensed under the SIL Open Font License 1.1
(see [`assets/fonts/OFL.txt`](assets/fonts/OFL.txt)), not under the repository's MIT licence.

## Assets

| File | Contents |
|---|---|
| `logo-vector.svg` | the badger mark, vector |
| `ratel-badger.png`, `ratel-badger-{128,512,1024}.png` | the badger mark, raster sizes |
| `ratel-mark.png` | the mark on its tile (app icon) |
| `ratel-og.png` | social card |
