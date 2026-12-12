"""Draws the README's images: the hero, the loop, and the link buttons, each for GitHub's dark
and light themes. The fonts (Geist, Geist Mono, Geist Pixel Square) are subset to the glyphs each
image uses and embedded, so an image looks the same everywhere GitHub shows it.

Run from the repository root, after `pnpm install` (the fonts come from the `geist` package):

    uv run --with fonttools --with brotli docs/assets/readme/build.py
"""

from __future__ import annotations

import base64
import glob
import io
import logging
import math
import random
from dataclasses import dataclass, field
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

logging.getLogger("fontTools.subset").setLevel(logging.ERROR)

OUT = Path(__file__).resolve().parent
ROOT = OUT.parents[2]

# ---------------------------------------------------------------------------------------------
# Fonts

_GEIST = sorted(glob.glob(str(ROOT / "node_modules/.pnpm/geist@*/node_modules/geist/dist/fonts")))
if not _GEIST:
    raise SystemExit("The geist package is missing: run `pnpm install` first.")
FONT_DIR = Path(_GEIST[-1])

FONTS = {
    "G": FONT_DIR / "geist-sans/Geist-Regular.woff2",
    "GM": FONT_DIR / "geist-sans/Geist-Medium.woff2",
    "GS": FONT_DIR / "geist-sans/Geist-SemiBold.woff2",
    "M": FONT_DIR / "geist-mono/GeistMono-Regular.woff2",
    "MM": FONT_DIR / "geist-mono/GeistMono-Medium.woff2",
    "P": FONT_DIR / "geist-pixel/GeistPixel-Square.woff2",
}
_loaded: dict[str, TTFont] = {}


def _font(name: str) -> TTFont:
    if name not in _loaded:
        _loaded[name] = TTFont(str(FONTS[name]))
    return _loaded[name]


def measure(s: str, font: str, size: float, ls: float = 0.0) -> float:
    """The advance width of `s` in px (no kerning), with `ls` px of letter-spacing per glyph."""
    f = _font(font)
    cmap = f.getBestCmap()
    hmtx = f["hmtx"]
    upm = f["head"].unitsPerEm
    width = 0.0
    for ch in s:
        glyph = cmap.get(ord(ch)) or cmap.get(ord("?"))
        width += hmtx[glyph][0] / upm * size + ls
    return width


def font_face(name: str, chars: set[str]) -> str:
    options = subset.Options()
    options.flavor = "woff2"
    options.layout_features = ["kern", "liga"]
    subsetter = subset.Subsetter(options=options)
    font = TTFont(str(FONTS[name]))
    subsetter.populate(text="".join(sorted(chars)))
    subsetter.subset(font)
    buf = io.BytesIO()
    font.flavor = "woff2"
    font.save(buf)
    data = base64.b64encode(buf.getvalue()).decode()
    return f"@font-face{{font-family:{name}R;src:url(data:font/woff2;base64,{data}) format('woff2')}}"


# ---------------------------------------------------------------------------------------------
# Themes: GitHub's page colors, with the Ratel brand on top.


@dataclass(frozen=True)
class Theme:
    name: str
    fg: str
    muted: str
    line: str
    card: str
    border: str
    accent: str
    accent_text: str
    brand: str
    on_accent: str = "#ffffff"


DARK = Theme("dark", "#e6edf3", "#9198a1", "#3d444d", "#151b23", "#3d444d", "#f6572c", "#ff7b52", "#eee3ce")
LIGHT = Theme("light", "#1f2328", "#59636e", "#c8d1da", "#f6f8fa", "#d1d9e0", "#ed5126", "#c4431f", "#023a2e")

BADGER = (
    "M516.661 80.3597C523.746 89.197 549.125 92.252 550.693 99.507C553.93 114.481 536.281 148.864 515.026 150.401"
    "C499.246 150.316 483.977 150.401 458.347 150.401C411.384 150.401 389.43 189.762 377.592 212.431C401.327 212.431"
    " 427.988 238.991 428.343 255.128H311.405C287.087 254.208 274.5 240.034 261.399 227.432C258.087 224.246 254.828"
    " 221.111 251.468 218.242C232.693 202.873 213.414 189.762 190.742 189.762C164.882 189.762 148.941 202.057 140.439"
    " 212.431C164.174 212.816 193.018 238.222 194.08 255.128C194.08 255.128 35.8639 255.128 34.2167 255.128C-10.2583"
    " 255.128 1.37132 170.982 1.37132 170.982C10.9359 71.0823 81.7848 0 165.741 0C187.704 0 203.645 4.22652 220.295"
    " 9.60571C232.616 13.9134 243.563 19.1101 254.286 24.201C280.864 36.8195 306.073 48.7876 347.469 44.9547C362.631"
    " 42.7731 375.699 38.6857 388.207 34.7734C404.337 29.7285 419.534 24.9748 437.092 24.9748C476.398 26.6533 502.591"
    " 61.6951 516.661 80.3597C518.696 83.0585 514.827 78.0784 516.661 80.3597ZM485.704 82.3408C485.704 77.0656 458.96"
    " 53.5748 437.092 53.5748C415.224 53.5748 388.207 64.9027 388.207 64.9027C369.316 72.5374 352.128 77.388 324.204"
    " 77.388C296.28 77.388 273.311 67.9161 259.43 61.6725C234.804 49.3408 197.82 32.1541 164.415 32.1541C49.406 35.2887"
    " 27.5914 169.031 34.2167 170.982C43.2003 173.627 77.7448 99.507 164.415 99.507C200.8 99.507 240.83 116.967 240.83"
    " 116.967C240.83 116.967 281.928 138.596 312.844 138.596C354.15 138.199 379.028 116.802 395.785 104.87C410.434"
    " 95.1171 423.198 86.2937 444.181 84.7187C458.347 83.6555 485.704 87.616 485.704 82.3408Z"
)

# 24 x 24 line icons, drawn with a 2 px round stroke.
ICONS = {
    "find": '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/>',
    "fix": '<path d="M4 20L14 10"/><path d="M17 3v4M15 5h4M19 11v3M17.5 12.5h3M9 3.5v2M8 4.5h2"/>',
    "test": '<circle cx="12" cy="12" r="8.5"/><path d="M8.2 12.3l2.6 2.6 5-5.2"/>',
    "ship": '<path d="M12 16V5M7.5 9.5L12 5l4.5 4.5M5 19.5h14"/>',
    "person": '<circle cx="12" cy="8.5" r="3.5"/><path d="M5.5 19.5c.8-3.4 3.5-5 6.5-5s5.7 1.6 6.5 5"/>',
    "agent": '<rect x="4" y="8" width="16" height="11.5" rx="3"/><path d="M12 8V4.5"/>'
    '<circle cx="9.3" cy="13.6" r=".9"/><circle cx="14.7" cy="13.6" r=".9"/>',
    "book": '<path d="M4 5.5A1.5 1.5 0 015.5 4H11v15H5.5A1.5 1.5 0 004 20.5zM20 5.5A1.5 1.5 0 0018.5 4H13v15h5.5'
    'a1.5 1.5 0 011.5 1.5z"/>',
    "arrow": '<path d="M5 12h14M13 6l6 6-6 6"/>',
    "globe": '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.3 3.5 8.5s-1.1 6.1-3.5 8.5'
    'c-2.4-2.4-3.5-5.3-3.5-8.5s1.1-6.1 3.5-8.5z"/>',
}

# Filled brand marks (Simple Icons, CC0), on a 24 x 24 box.
BRANDS = {
    "discord": (
        "M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083"
        " 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363"
        " 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0"
        " 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952"
        " 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258"
        "-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0"
        " 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766"
        " 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219"
        " 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286z"
        "M8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952"
        " 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332"
        ".9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z"
    ),
    "x": (
        "M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243"
        " 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"
    ),
    "linkedin": (
        "M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414"
        "v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0"
        " 01-2.063-2.065 2.064 2.064 0 112.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774"
        " 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"
    ),
}


# ---------------------------------------------------------------------------------------------
# An SVG under construction: it records which glyphs each font draws, to subset them at the end.


@dataclass
class Svg:
    width: int
    height: int
    title: str
    body: list[str] = field(default_factory=list)
    css: list[str] = field(default_factory=list)
    chars: dict[str, set[str]] = field(default_factory=dict)

    def add(self, s: str) -> None:
        self.body.append(s)

    def text(
        self,
        x: float,
        y: float,
        s: str,
        font: str,
        size: float,
        fill: str,
        anchor: str = "start",
        ls: float = 0.0,
        extra: str = "",
    ) -> None:
        self.chars.setdefault(font, set()).update(s)
        esc = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        spacing = f' letter-spacing="{ls:g}"' if ls else ""
        self.add(
            f'<text x="{x:.1f}" y="{y:.1f}" font-family="{font}R" font-size="{size:g}" fill="{fill}"'
            f' text-anchor="{anchor}"{spacing}{extra}>{esc}</text>'
        )

    def render(self) -> str:
        faces = "".join(font_face(name, chars) for name, chars in sorted(self.chars.items()))
        return (
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.width}" height="{self.height}"'
            f' viewBox="0 0 {self.width} {self.height}" fill="none" role="img" aria-label="{self.title}">'
            f"<title>{self.title}</title><style>{faces}{''.join(self.css)}</style>"
            + "".join(self.body)
            + "</svg>\n"
        )


def icon(name: str, cx: float, cy: float, size: float, stroke: str, extra: str = "") -> str:
    k = size / 24
    return (
        f'<g transform="translate({cx - size / 2:.2f} {cy - size / 2:.2f}) scale({k:.4f})" stroke="{stroke}"'
        f' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"{extra}>{ICONS[name]}</g>'
    )


def badger(x: float, y: float, width: float, fill: str) -> str:
    k = width / 552
    return f'<path transform="translate({x:.2f} {y:.2f}) scale({k:.5f})" d="{BADGER}" fill="{fill}"/>'


# ---------------------------------------------------------------------------------------------
# Hero


def hero(t: Theme) -> str:
    w, h = 960, 380
    svg = Svg(w, h, "Ratel: from real runs to better agents")
    rnd = random.Random(7)

    # A dot field at the sides, fading towards the text. A few dots light up now and then.
    dots: list[str] = []
    twinkle: list[str] = []
    for gy in range(14, h, 18):
        for gx in range(14, w, 18):
            side = abs(gx - w / 2)
            o = max(0.0, min(1.0, (side - 300) / 150))
            fade_y = 1 - abs(gy - h / 2) / (h / 2) * 0.55
            o *= fade_y
            if o < 0.05:
                continue
            if rnd.random() < 0.06:
                delay = rnd.uniform(0, 6)
                twinkle.append(
                    f'<rect x="{gx - 1.5}" y="{gy - 1.5}" width="3" height="3" fill="{t.accent}" opacity="0">'
                    f'<animate attributeName="opacity" values="0;{0.25 + o * 0.6:.2f};0" dur="3s"'
                    f' begin="{delay:.2f}s" repeatCount="indefinite"/></rect>'
                )
            dots.append(f'<rect x="{gx - 1}" y="{gy - 1}" width="2" height="2" opacity="{o * 0.55:.2f}"/>')
    svg.add(f'<g fill="{t.muted}">{"".join(dots)}</g>')
    svg.add("".join(twinkle))

    svg.css.append(
        ".up{opacity:0;animation:up .9s cubic-bezier(.22,1,.36,1) forwards}"
        "@keyframes up{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}"
        ".px{animation:px 4.5s steps(1) infinite}"
        "@keyframes px{0%,100%{opacity:1}3%{opacity:.25}6%{opacity:1}}"
        "@media (prefers-reduced-motion:reduce){.up,.px{animation:none;opacity:1}}"
    )

    # Logo lockup
    word_w = measure("Ratel", "GS", 30, -0.6)
    mark_w = 64
    total = mark_w + 12 + word_w
    x0 = (w - total) / 2
    svg.add('<g class="up" style="animation-delay:.05s">')
    svg.add(badger(x0, 30, mark_w, t.brand))
    svg.text(x0 + mark_w + 12, 57, "Ratel", "GS", 30, t.fg, ls=-0.6)
    svg.add("</g>")

    svg.add('<g class="up" style="animation-delay:.2s">')
    svg.text(w / 2, 112, "THE CONTINUOUS IMPROVEMENT LAYER FOR AI AGENTS", "MM", 13, t.accent_text, "middle", 2.4)
    svg.add("</g>")

    size = 66
    svg.add('<g class="up" style="animation-delay:.35s">')
    svg.text(w / 2, 190, "From real runs", "GM", size, t.fg, "middle", -2.6)
    svg.add("</g>")

    # Line 2: "to better agents." with "better" in the pixel face, one <text> per letter so each
    # letter can flicker on its own.
    b = "better"
    c = "agents."
    space = measure(" ", "GM", size, -2.6)
    wa = measure("to", "GM", size, -2.6) + space
    wb = measure(b, "P", size * 1.04, -0.5)
    wc = measure(c, "GM", size, -2.6)
    x = (w - (wa + wb + space + wc)) / 2
    svg.add('<g class="up" style="animation-delay:.5s">')
    svg.text(x, 262, "to", "GM", size, t.fg, ls=-2.6)
    bx = x + wa
    for i, ch in enumerate(b):
        svg.text(bx, 262, ch, "P", size * 1.04, t.accent_text, ls=-0.5,
                 extra=f' class="px" style="animation-delay:{1.6 + i * 0.09:.2f}s"')
        bx += measure(ch, "P", size * 1.04, -0.5)
    svg.text(x + wa + wb + space, 262, c, "GM", size, t.fg, ls=-2.6)
    svg.add("</g>")

    svg.add('<g class="up" style="animation-delay:.7s">')
    svg.text(w / 2, 316, "Ratel reads your agent's traces, finds what goes wrong,", "G", 20, t.muted, "middle")
    svg.text(w / 2, 344, "and hands you the fix, tested on your own runs.", "G", 20, t.muted, "middle")
    svg.add("</g>")
    return svg.render()


# ---------------------------------------------------------------------------------------------
# The loop: traces in, find, fix, test, ship, and back to production.


class Path2D:
    """A path of lines, quadratics and cubics that knows its length, to time the animation."""

    def __init__(self, x: float, y: float) -> None:
        self.d = [f"M{x:g} {y:g}"]
        self.pts: list[tuple[float, float]] = [(x, y)]

    @property
    def end(self) -> tuple[float, float]:
        return self.pts[-1]

    def line(self, x: float, y: float) -> Path2D:
        self.d.append(f"L{x:g} {y:g}")
        self.pts.append((x, y))
        return self

    def _sample(self, fn, n: int = 40) -> None:
        for i in range(1, n + 1):
            self.pts.append(fn(i / n))

    def quad(self, cx: float, cy: float, x: float, y: float) -> Path2D:
        x0, y0 = self.end
        self.d.append(f"Q{cx:g} {cy:g} {x:g} {y:g}")
        self._sample(lambda s: ((1 - s) ** 2 * x0 + 2 * (1 - s) * s * cx + s * s * x,
                                (1 - s) ** 2 * y0 + 2 * (1 - s) * s * cy + s * s * y))
        return self

    def cubic(self, c1x: float, c1y: float, c2x: float, c2y: float, x: float, y: float) -> Path2D:
        x0, y0 = self.end
        self.d.append(f"C{c1x:g} {c1y:g} {c2x:g} {c2y:g} {x:g} {y:g}")

        def at(s: float) -> tuple[float, float]:
            m = 1 - s
            return (m**3 * x0 + 3 * m * m * s * c1x + 3 * m * s * s * c2x + s**3 * x,
                    m**3 * y0 + 3 * m * m * s * c1y + 3 * m * s * s * c2y + s**3 * y)

        self._sample(at)
        return self

    def length(self) -> float:
        return sum(math.dist(a, b) for a, b in zip(self.pts, self.pts[1:]))

    def length_to_x(self, x: float) -> float:
        """The length from the start to the first point at or after `x` (left to right)."""
        total = 0.0
        for a, b in zip(self.pts, self.pts[1:]):
            if a[0] <= x <= b[0] and b[0] != a[0]:
                return total + math.dist(a, b) * (x - a[0]) / (b[0] - a[0])
            total += math.dist(a, b)
        return total

    def svg(self) -> str:
        return " ".join(self.d)


@dataclass(frozen=True)
class Station:
    key: str
    x: float
    number: str
    title: str
    lines: tuple[str, str]
    card: tuple[str, str]


STATIONS = (
    Station("find", 312, "01", "Find", ("What goes wrong,", "worst first"), ("lookup_order", "times out in 9 runs")),
    Station("fix", 486, "02", "Fix", ("The change to make,", "drafted for you"), ("+ retry on timeout", "+ sharper tool docs")),
    Station("test", 660, "03", "Test", ("Replayed on your", "own past runs"), ("48 runs replayed", "no regressions")),
    Station("ship", 872, "04", "Ship", ("A pull request, or", "live through the SDK"), ("PR #212 opened", "fix: lookup_order")),
)

SOURCES = (
    "OpenTelemetry",
    "Vercel AI SDK",
    "Mastra",
    "LangGraph",
    "OpenAI Agents SDK",
    "Pydantic AI",
    "Claude Agent SDK",
    "Langfuse, LangSmith",
)


def loop(t: Theme) -> str:
    w, h = 960, 488
    svg = Svg(w, h, "How Ratel works: traces come in; Ratel finds, fixes, tests and ships; new runs feed the next round")
    dur = 10
    out, run = 0.62, 0.84  # the pulse reaches Ship at `out` and is home at `run`; then the loop holds
    track_y = 202

    # Sources
    svg.text(24, 38, "YOUR AGENT'S TRACES", "MM", 12, t.muted, ls=1.4)
    chip_w, chip_h = 178, 30
    for i, name in enumerate(SOURCES):
        y = 54 + i * 38
        cy = y + chip_h / 2
        svg.add(f'<rect x="24" y="{y}" width="{chip_w}" height="{chip_h}" rx="8" fill="{t.card}" stroke="{t.border}"/>')
        svg.add(
            f'<rect x="36" y="{cy - 3}" width="6" height="6" rx="1" fill="{t.muted}">'
            f'<animate attributeName="fill" values="{t.muted};{t.accent};{t.muted};{t.muted}"'
            f' keyTimes="0;0.03;0.08;1" dur="{dur}s" begin="{i * 0.04:.2f}s" repeatCount="indefinite"/></rect>'
        )
        svg.text(52, cy + 5, name, "G", 14, t.fg)
        # Fan into the track; a dash pattern flows along it, like traces streaming in.
        d = f"M{24 + chip_w} {cy}C{236} {cy} {236} {track_y} {262} {track_y}"
        svg.add(f'<path d="{d}" stroke="{t.line}" stroke-width="1.5"/>')
        svg.add(
            f'<path d="{d}" stroke="{t.accent}" stroke-width="1.5" stroke-dasharray="3 9" opacity=".7">'
            f'<animate attributeName="stroke-dashoffset" values="24;0" dur="1.2s" repeatCount="indefinite"/></path>'
        )

    # The pulse's route: along the track, over the approval, down and back to production.
    test, ship = STATIONS[2], STATIONS[3]
    a0, a1 = test.x + 30, ship.x - 30
    mid = (a0 + a1) / 2
    p = Path2D(262, track_y).line(a0, track_y)
    p.cubic(a0 + 36, track_y, a0 + 36, 132, mid, 132).cubic(a1 - 36, 132, a1 - 36, track_y, a1, track_y)
    p.line(920, track_y).quad(940, track_y, 940, track_y + 20).line(940, 418).quad(940, 438, 920, 438)
    p.line(132, 438).quad(112, 438, 112, 418).line(112, 360)
    length = p.length()

    # The plain track, the "or automatic" shortcut, and the lit trail that follows the pulse.
    svg.add(f'<path d="{p.svg()}" stroke="{t.line}" stroke-width="1.5"/>')
    svg.add(f'<path d="M{a0} {track_y}H{a1}" stroke="{t.line}" stroke-width="1.5" stroke-dasharray="3 5"/>')
    svg.text(mid, track_y + 22, "or automatic", "M", 12, t.muted, "middle")
    svg.add(f'<path d="M106 368l6-8 6 8" stroke="{t.line}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>')
    # The pulse takes `out` of the loop to reach Ship, then hurries home by `run`.
    to_ship = p.length_to_x(ship.x)
    kp = to_ship / length
    times = f"0;{out};{run};1"
    svg.add(
        f'<path d="{p.svg()}" stroke="{t.accent}" stroke-width="2" stroke-dasharray="{length:.0f}"'
        f' stroke-dashoffset="{length:.0f}" stroke-linecap="round">'
        f'<animate attributeName="stroke-dashoffset" values="{length:.0f};{length - to_ship:.0f};0;0" keyTimes="{times}"'
        f' dur="{dur}s" repeatCount="indefinite"/>'
        f'<animate attributeName="opacity" values="1;1;0" keyTimes="0;0.93;1" dur="{dur}s" repeatCount="indefinite"/>'
        "</path>"
    )
    svg.add(
        f'<circle r="5" fill="{t.accent}"><animateMotion path="{p.svg()}" keyPoints="0;{kp:.4f};1;1" keyTimes="{times}"'
        f' calcMode="linear" dur="{dur}s" repeatCount="indefinite"/>'
        f'<animate attributeName="opacity" values="1;1;0;0" keyTimes="0;{run};{run + 0.02};1" dur="{dur}s"'
        ' repeatCount="indefinite"/></circle>'
    )

    # Human approval
    svg.text(mid, 104, "You approve", "G", 13, t.muted, "middle")
    svg.add(f'<circle cx="{mid}" cy="132" r="15" fill="{t.card}" stroke="{t.border}"/>')
    svg.add(icon("person", mid, 132, 18, t.fg))

    # Stations
    def at(x: float) -> float:
        return p.length_to_x(x) / to_ship * out

    for s in STATIONS:
        k = at(s.x)
        on = f"0;{k:.3f};{k + 0.015:.3f};0.95;1"
        svg.add(
            f'<rect x="{s.x - 30}" y="{track_y - 30}" width="60" height="60" rx="16" fill="{t.card}" stroke="{t.border}">'
            f'<animate attributeName="fill" values="{t.card};{t.card};{t.accent};{t.accent};{t.card}" keyTimes="{on}"'
            f' dur="{dur}s" repeatCount="indefinite"/>'
            f'<animate attributeName="stroke" values="{t.border};{t.border};{t.accent};{t.accent};{t.border}"'
            f' keyTimes="{on}" dur="{dur}s" repeatCount="indefinite"/></rect>'
        )
        anim = (
            f'<animate attributeName="stroke" values="{t.fg};{t.fg};{t.on_accent};{t.on_accent};{t.fg}"'
            f' keyTimes="{on}" dur="{dur}s" repeatCount="indefinite"/>'
        )
        svg.add(icon(s.key, s.x, track_y, 26, t.fg).replace("</g>", anim + "</g>"))
        svg.text(s.x, 256, s.number, "M", 12, t.accent_text, "middle")
        svg.text(s.x, 283, s.title, "GM", 22, t.fg, "middle", -0.4)
        svg.text(s.x, 306, s.lines[0], "G", 14, t.muted, "middle")
        svg.text(s.x, 324, s.lines[1], "G", 14, t.muted, "middle")

        # The example card, shown once the pulse reaches its station.
        cw = 164
        show = f"0;{k + 0.01:.3f};{k + 0.05:.3f};0.95;1"
        svg.add(
            f'<g opacity="0"><animate attributeName="opacity" values="0;0;1;1;0" keyTimes="{show}" dur="{dur}s"'
            ' repeatCount="indefinite"/>'
        )
        svg.add(
            f'<rect x="{s.x - cw / 2}" y="342" width="{cw}" height="54" rx="10" fill="{t.card}" stroke="{t.accent}"'
            ' stroke-opacity=".55"/>'
        )
        svg.text(s.x - cw / 2 + 12, 364, s.card[0], "MM", 12, t.accent_text)
        svg.text(s.x - cw / 2 + 12, 383, s.card[1], "M", 12, t.fg)
        svg.add("</g>")

    # Production, on the way back
    bx = 526
    svg.add(f'<circle cx="{bx}" cy="438" r="17" fill="{t.card}" stroke="{t.border}"/>')
    svg.add(icon("agent", bx, 438, 20, t.fg))
    svg.text(bx, 476, "Your agent, in production. Every new run feeds the next round.", "G", 13, t.muted, "middle")
    return svg.render()


# ---------------------------------------------------------------------------------------------
# Link buttons: one look on both themes (filled), so no <picture> is needed for them.


@dataclass(frozen=True)
class Button:
    file: str
    label: str
    glyph: str  # an ICONS key, or "brand:<BRANDS key>"
    primary: bool = False


BUTTONS = (
    Button("btn-get-started", "Get started", "arrow", primary=True),
    Button("btn-docs", "Docs", "book"),
    Button("btn-discord", "Discord", "brand:discord"),
    Button("btn-x", "Follow on X", "brand:x"),
    Button("btn-linkedin", "LinkedIn", "brand:linkedin"),
)


def button(b: Button) -> str:
    h, pad, gap, size = 40, 16, 9, 16
    fg = "#ffffff" if b.primary else "#eee3ce"
    bg = "#ed5126" if b.primary else "#023a2e"
    tw = measure(b.label, "GM", 15, -0.1)
    w = math.ceil(pad + size + gap + tw + pad)
    svg = Svg(w, h, b.label)
    svg.add(f'<rect x=".5" y=".5" width="{w - 1}" height="{h - 1}" rx="10" fill="{bg}" stroke="#ffffff" stroke-opacity=".14"/>')
    if b.glyph.startswith("brand:"):
        k = size / 24
        svg.add(
            f'<path transform="translate({pad} {(h - size) / 2}) scale({k:.4f})" d="{BRANDS[b.glyph[6:]]}" fill="{fg}"/>'
        )
    else:
        svg.add(icon(b.glyph, pad + size / 2, h / 2, size + 1, fg))
    svg.text(pad + size + gap, h / 2 + 5.2, b.label, "GM", 15, fg, ls=-0.1)
    return svg.render()


def mark(t: Theme) -> str:
    """The badger alone, for the README's foot."""
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="552" height="256" viewBox="0 0 552 256" fill="none"'
        f' role="img" aria-label="Ratel"><title>Ratel</title><path d="{BADGER}" fill="{t.brand}"/></svg>\n'
    )


def main() -> None:
    for theme in (DARK, LIGHT):
        (OUT / f"mark-{theme.name}.svg").write_text(mark(theme))
        (OUT / f"hero-{theme.name}.svg").write_text(hero(theme))
        (OUT / f"loop-{theme.name}.svg").write_text(loop(theme))
    for b in BUTTONS:
        (OUT / f"{b.file}.svg").write_text(button(b))
    for f in sorted(OUT.glob("*.svg")):
        print(f"{f.name:28} {f.stat().st_size / 1024:6.1f} KB")


if __name__ == "__main__":
    main()
