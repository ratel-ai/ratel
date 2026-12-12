"""Shared parts of the README's images: the embedded fonts, GitHub's two themes with the Ratel
brand on top, line icons, an SVG builder that subsets its fonts, and SMIL timeline helpers.
"""

from __future__ import annotations

import base64
import glob
import io
import logging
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
    good: str = "#3fb950"


DARK = Theme("dark", "#e6edf3", "#9198a1", "#3d444d", "#151b23", "#3d444d", "#f6572c", "#ff7b52", "#eee3ce")
LIGHT = Theme(
    "light", "#1f2328", "#59636e", "#c8d1da", "#f6f8fa", "#d1d9e0", "#ed5126", "#c4431f", "#023a2e", good="#1a7f37"
)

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
    "copy": '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.5"/><path d="M15.5 8.5V6A2 2 0 0013.5 4H6'
    'A2 2 0 004 6v7.5a2 2 0 002 2h2.5"/>',
    "arrow": '<path d="M5 12h14M13 6l6 6-6 6"/>',
    "globe": '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.3 3.5 8.5s-1.1 6.1-3.5 8.5'
    'c-2.4-2.4-3.5-5.3-3.5-8.5s1.1-6.1 3.5-8.5z"/>',
}

# Filled brand marks (Simple Icons, CC0), on a 24 x 24 box.
BRANDS = {
    "aws": (
        "M6.763 10.036c0 .296.032.535.088.71.064.176.144.368.256.576.04.063.056.127.056.183 0 .08-.048.16-.15"
        "2.24l-.503.335a.383.383 0 0 1-.208.072c-.08 0-.16-.04-.239-.112a2.47 2.47 0 0 1-.287-.375 6.18 6.18 "
        "0 0 1-.248-.471c-.622.734-1.405 1.101-2.347 1.101-.67 0-1.205-.191-1.596-.574-.391-.384-.59-.894-.59"
        "-1.533 0-.678.239-1.23.726-1.644.487-.415 1.133-.623 1.955-.623.272 0 .551.024.846.064.296.04.6.104."
        "918.176v-.583c0-.607-.127-1.03-.375-1.277-.255-.248-.686-.367-1.3-.367-.28 0-.568.031-.863.103-.295."
        "072-.583.16-.862.272a2.287 2.287 0 0 1-.28.104.488.488 0 0 1-.127.023c-.112 0-.168-.08-.168-.247v-.3"
        "91c0-.128.016-.224.056-.28a.597.597 0 0 1 .224-.167c.279-.144.614-.264 1.005-.36a4.84 4.84 0 0 1 1.2"
        "46-.151c.95 0 1.644.216 2.091.647.439.43.662 1.085.662 1.963v2.586zm-3.24 1.214c.263 0 .534-.048.822"
        "-.144.287-.096.543-.271.758-.51.128-.152.224-.32.272-.512.047-.191.08-.423.08-.694v-.335a6.66 6.66 0"
        " 0 0-.735-.136 6.02 6.02 0 0 0-.75-.048c-.535 0-.926.104-1.19.32-.263.215-.39.518-.39.917 0 .375.095"
        ".655.295.846.191.2.47.296.838.296zm6.41.862c-.144 0-.24-.024-.304-.08-.064-.048-.12-.16-.168-.311L7."
        "586 5.55a1.398 1.398 0 0 1-.072-.32c0-.128.064-.2.191-.2h.783c.151 0 .255.025.31.08.065.048.113.16.1"
        "6.312l1.342 5.284 1.245-5.284c.04-.16.088-.264.151-.312a.549.549 0 0 1 .32-.08h.638c.152 0 .256.025."
        "32.08.063.048.12.16.151.312l1.261 5.348 1.381-5.348c.048-.16.104-.264.16-.312a.52.52 0 0 1 .311-.08h"
        ".743c.127 0 .2.065.2.2 0 .04-.009.08-.017.128a1.137 1.137 0 0 1-.056.2l-1.923 6.17c-.048.16-.104.263"
        "-.168.311a.51.51 0 0 1-.303.08h-.687c-.151 0-.255-.024-.32-.08-.063-.056-.119-.16-.15-.32l-1.238-5.1"
        "48-1.23 5.14c-.04.16-.087.264-.15.32-.065.056-.177.08-.32.08zm10.256.215c-.415 0-.83-.048-1.229-.143"
        "-.399-.096-.71-.2-.918-.32-.128-.071-.215-.151-.247-.223a.563.563 0 0 1-.048-.224v-.407c0-.167.064-."
        "247.183-.247.048 0 .096.008.144.024.048.016.12.048.2.08.271.12.566.215.878.279.319.064.63.096.95.096"
        ".502 0 .894-.088 1.165-.264a.86.86 0 0 0 .415-.758.777.777 0 0 0-.215-.559c-.144-.151-.416-.287-.807"
        "-.415l-1.157-.36c-.583-.183-1.014-.454-1.277-.813a1.902 1.902 0 0 1-.4-1.158c0-.335.073-.63.216-.886"
        ".144-.255.335-.479.575-.654.24-.184.51-.32.83-.415.32-.096.655-.136 1.006-.136.175 0 .359.008.535.03"
        "2.183.024.35.056.518.088.16.04.312.08.455.127.144.048.256.096.336.144a.69.69 0 0 1 .24.2.43.43 0 0 1"
        " .071.263v.375c0 .168-.064.256-.184.256a.83.83 0 0 1-.303-.096 3.652 3.652 0 0 0-1.532-.311c-.455 0-"
        ".815.071-1.062.223-.248.152-.375.383-.375.71 0 .224.08.416.24.567.159.152.454.304.877.44l1.134.358c."
        "574.184.99.44 1.237.767.247.327.367.702.367 1.117 0 .343-.072.655-.207.926-.144.272-.336.511-.583.70"
        "3-.248.2-.543.343-.886.447-.36.111-.734.167-1.142.167zM21.698 16.207c-2.626 1.94-6.442 2.969-9.722 2"
        ".969-4.598 0-8.74-1.7-11.87-4.526-.247-.223-.024-.527.272-.351 3.384 1.963 7.559 3.153 11.877 3.153 "
        "2.914 0 6.114-.607 9.06-1.852.439-.2.814.287.383.607zM22.792 14.961c-.336-.43-2.22-.207-3.074-.103-."
        "255.032-.295-.192-.063-.36 1.5-1.053 3.967-.75 4.254-.399.287.36-.08 2.826-1.485 4.007-.215.184-.423"
        ".088-.327-.151.32-.79 1.03-2.57.695-2.994z"
    ),
    "azure": (
        "M22.379 23.343a1.62 1.62 0 0 0 1.536-2.14v.002L17.35 1.76A1.62 1.62 0 0 0 15.816.657H8.184A1.62 1.62"
        " 0 0 0 6.65 1.76L.086 21.204a1.62 1.62 0 0 0 1.536 2.139h4.741a1.62 1.62 0 0 0 1.535-1.103l.977-2.89"
        "2 4.947 3.675c.28.208.618.32.966.32m-3.084-12.531 3.624 10.739a.54.54 0 0 1-.51.713v-.001h-.03a.54.5"
        "4 0 0 1-.322-.106l-9.287-6.9h4.853m6.313 7.006c.116-.326.13-.694.007-1.058L9.79 1.76a1.722 1.722 0 0"
        " 0-.007-.02h6.034a.54.54 0 0 1 .512.366l6.562 19.445a.54.54 0 0 1-.338.684"
    ),
    "gcp": (
        "M12.19 2.38a9.344 9.344 0 0 0-9.234 6.893c.053-.02-.055.013 0 0-3.875 2.551-3.922 8.11-.247 10.941l."
        "006-.007-.007.03a6.717 6.717 0 0 0 4.077 1.356h5.173l.03.03h5.192c6.687.053 9.376-8.605 3.835-12.35a"
        "9.365 9.365 0 0 0-2.821-4.552l-.043.043.006-.05A9.344 9.344 0 0 0 12.19 2.38zm-.358 4.146c1.244-.04 "
        "2.518.368 3.486 1.15a5.186 5.186 0 0 1 1.862 4.078v.518c3.53-.07 3.53 5.262 0 5.193h-5.193l-.008.009"
        "v-.04H6.785a2.59 2.59 0 0 1-1.067-.23h.001a2.597 2.597 0 1 1 3.437-3.437l3.013-3.012A6.747 6.747 0 0"
        " 0 8.11 8.24c.018-.01.04-.026.054-.023a5.186 5.186 0 0 1 3.67-1.69z"
    ),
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
# Timelines: SMIL animations that loop over `dur` seconds, given as (seconds, value) points.


def _points(pts: list[tuple[float, str]], dur: float) -> list[tuple[float, str]]:
    out = sorted(pts, key=lambda p: p[0])
    if out[0][0] > 0:
        out.insert(0, (0.0, out[0][1]))
    if out[-1][0] < dur:
        out.append((dur, out[-1][1]))
    return out


EASE = ".22 1 .36 1"  # ease-out: fast in, soft landing, as the site's motion


def _ease(n: int) -> str:
    return f' calcMode="spline" keySplines="{";".join([EASE] * (n - 1))}"'


def tl(attr: str, pts: list[tuple[float, object]], dur: float) -> str:
    """An <animate> of `attr` through the points, eased, looping every `dur` seconds."""
    p = _points([(t, str(v)) for t, v in pts], dur)
    times = ";".join(f"{min(t / dur, 1):.4f}" for t, _ in p)
    values = ";".join(v for _, v in p)
    return (
        f'<animate attributeName="{attr}" values="{values}" keyTimes="{times}" dur="{dur}s"'
        f'{_ease(len(p))} repeatCount="indefinite"/>'
    )


def tl_move(pts: list[tuple[float, tuple[float, float]]], dur: float) -> str:
    """An <animateTransform> translate through (seconds, (x, y)) points."""
    p = _points([(t, f"{x:g} {y:g}") for t, (x, y) in pts], dur)
    times = ";".join(f"{min(t / dur, 1):.4f}" for t, _ in p)
    values = ";".join(v for _, v in p)
    return (
        f'<animateTransform attributeName="transform" type="translate" values="{values}" keyTimes="{times}"'
        f' dur="{dur}s"{_ease(len(p))} repeatCount="indefinite"/>'
    )


def shown(t_in: float, t_out: float, dur: float, fade: float = 0.35) -> str:
    """Opacity 0 until `t_in`, 1 until `t_out`, then 0 again: a fade in and a fade out."""
    return tl("opacity", [(t_in, 0), (t_in + fade, 1), (t_out, 1), (min(t_out + fade, dur), 0)], dur)
