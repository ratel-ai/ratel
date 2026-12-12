"""The Ratel brand for the README's images, as ratel.sh draws it: the palette, Acid Grotesk
headlines with a Geist Pixel word, the engraved badgers, grain, the flowing orange-forest
gradient of the hero, and the forest panel of the use cases.

Acid Grotesk is a licensed font, so its file never enters this repository: the images carry
its glyphs as vector outlines, shaped with HarfBuzz (kerning included). The build reads the font
from a ratel-websites checkout: `RATEL_WEBSITES` (default: `../ratel-websites`, next to this
repository).
"""

from __future__ import annotations

import base64
import io
import os
from dataclasses import dataclass
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from kit import FONTS, ROOT, Svg, measure
from PIL import Image

# Colors, from @ratel/brand and ratel.sh
BASE = "#001c16"
BASE_DEEP = "#00130f"
FOREST = "#023a2e"
FOREST_300 = "#0c4d3e"
CREAM = "#eee3ce"
CREAM_DIM = "#d9cdb4"
CORAL = "#ed5126"
CORAL_DEEP = "#c4431f"
ORANGE = "#d42e00"
GREEN = "#239452"
PAPER = "#fafafa"
INK = "#062019"

_WEBSITES = Path(os.environ.get("RATEL_WEBSITES", ROOT.parent / "ratel-websites"))
DISPLAY = {
    "AG": _WEBSITES / "apps/web/public/fonts/acid-grotesk-medium.woff2",
    "AGB": _WEBSITES / "apps/web/public/fonts/acid-grotesk-bold.woff2",
}
BADGERS = ROOT / "web/public/badgers"


# ---------------------------------------------------------------------------------------------
# Outlined text, shaped by HarfBuzz


@dataclass
class _Face:
    tt: TTFont
    hb: hb.Font
    upm: int


_faces: dict[str, _Face] = {}


def _face(name: str) -> _Face:
    if name not in _faces:
        path = DISPLAY.get(name) or FONTS[name]
        if not Path(path).exists():
            raise SystemExit(f"{path} is missing: set RATEL_WEBSITES to a ratel-websites checkout.")
        tt = TTFont(str(path))
        tt.flavor = None
        raw = io.BytesIO()
        tt.save(raw)
        font = hb.Font(hb.Face(raw.getvalue()))
        _faces[name] = _Face(tt, font, tt["head"].unitsPerEm)
    return _faces[name]


def shaped(text: str, font: str, size: float, x: float, y: float, ls: float = 0.0) -> tuple[str, float]:
    """The outline of `text` as path data with its baseline at (x, y), and its advance in px."""
    f = _face(font)
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    hb.shape(f.hb, buf, {"kern": True, "liga": True})
    glyphs = f.tt.getGlyphSet()
    order = f.tt.getGlyphOrder()
    k = size / f.upm
    pen_x = 0.0
    parts: list[str] = []
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions, strict=True):
        pen = SVGPathPen(glyphs)
        gx = x + (pen_x + pos.x_offset) * k
        gy = y - pos.y_offset * k
        glyphs[order[info.codepoint]].draw(TransformPen(pen, (k, 0, 0, -k, gx, gy)))
        parts.append(pen.getCommands())
        pen_x += pos.x_advance + ls / k
    return "".join(parts), pen_x * k


@dataclass(frozen=True)
class Run:
    """A piece of a headline: its text, its face (AG, AGB, or P for Geist Pixel) and its color."""

    text: str
    font: str = "AG"
    color: str = CREAM


def headline(svg: Svg, x: float, y: float, lines: list[list[Run]], size: float, leading: float,
             anchor: str = "start", extra: str = "") -> None:
    """Draws lines of runs, like the headings of ratel.sh: one face per word, tight tracking."""
    for i, line in enumerate(lines):
        widths = []
        for r in line:
            s = size * 1.02 if r.font == "P" else size
            ls = -0.3 if r.font == "P" else -0.03 * size
            widths.append(shaped(r.text, r.font, s, 0, 0, ls)[1])
        total = sum(widths)
        cx = x - total / 2 if anchor == "middle" else x
        for r, wid in zip(line, widths, strict=True):
            s = size * 1.02 if r.font == "P" else size
            ls = -0.3 if r.font == "P" else -0.03 * size
            d, _ = shaped(r.text, r.font, s, cx, y + i * leading, ls)
            svg.add(f'<path d="{d}" fill="{r.color}"{extra}/>')
            cx += wid


def paragraph(svg: Svg, x: float, y: float, lines: list[str], size: float, color: str, leading: float,
              opacity: float = 1.0, anchor: str = "start") -> None:
    op = f' fill-opacity="{opacity:g}"' if opacity < 1 else ""
    for i, s in enumerate(lines):
        svg.text(x, y + i * leading, s, "G", size, color, anchor, extra=op)


def eyebrow(svg: Svg, x: float, y: float, s: str, color: str = CORAL, anchor: str = "start") -> None:
    svg.text(x, y, s.upper(), "GS", 12, color, anchor, 2.4)


# ---------------------------------------------------------------------------------------------
# Images, grain and backgrounds


def badger(name: str, x: float, y: float, height: float, extra: str = "") -> str:
    """An engraved badger from web/public/badgers, cropped to its pixels, as an embedded WebP.
    (x, y) is the top-left; the width follows the pose."""
    im = Image.open(BADGERS / f"{name}.png").convert("RGBA")
    im = im.crop(im.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox())
    scale = height * 2 / im.height  # twice the drawn size, for sharp screens
    im = im.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=84, method=6)
    data = base64.b64encode(buf.getvalue()).decode()
    w = im.width / 2
    return (
        f'<image x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{height:.1f}"'
        f' href="data:image/webp;base64,{data}"{extra}/>'
    )


def badger_width(name: str, height: float) -> float:
    im = Image.open(BADGERS / f"{name}.png").convert("RGBA")
    box = im.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()
    return (box[2] - box[0]) * height / (box[3] - box[1])


def grain_filter(fid: str = "grain", amount: float = 0.07) -> str:
    """A fine film grain, as on ratel.sh; apply it to a rect over the art."""
    return (
        f'<filter id="{fid}" x="0" y="0" width="100%" height="100%">'
        '<feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" seed="7" stitchTiles="stitch"/>'
        f'<feColorMatrix values="0 0 0 0 0.93  0 0 0 0 0.89  0 0 0 0 0.81  0 0 0 {amount:g} 0"/></filter>'
    )


def panel(svg: Svg, w: float, h: float, cid: str, fill: str = FOREST, radius: float = 28) -> None:
    """Opens a rounded panel: a clip for what goes inside, its fill and its grain.
    Close it with `close_panel`."""
    svg.add(
        f'<defs><clipPath id="{cid}"><rect width="{w}" height="{h}" rx="{radius}"/></clipPath>'
        f"{grain_filter(cid + 'g')}</defs>"
    )
    svg.add(f'<g clip-path="url(#{cid})"><rect width="{w}" height="{h}" fill="{fill}"/>')


def close_panel(svg: Svg, w: float, h: float, cid: str, radius: float = 28, border: str = CREAM,
                border_opacity: float = 0.12) -> None:
    svg.add(f'<rect width="{w}" height="{h}" filter="url(#{cid}g)" opacity=".9"/>')
    svg.add("</g>")
    svg.add(
        f'<rect x=".5" y=".5" width="{w - 1}" height="{h - 1}" rx="{radius - 0.5}" fill="none" stroke="{border}"'
        f' stroke-opacity="{border_opacity:g}"/>'
    )


def flow_gradient(w: float, h: float, gid: str, dur: float = 18.0) -> str:
    """The hero's flowing gradient of ratel.sh (orange, forest, coral-deep on the base), as soft
    blurred shapes that drift."""
    blobs = (
        (ORANGE, 0.95, w * 0.92, h * 0.05, w * 0.36, h * 0.55, (-40, 30)),
        (CORAL_DEEP, 0.8, w * 0.70, h * 1.00, w * 0.30, h * 0.45, (50, -20)),
        (FOREST_300, 1.0, w * 0.18, h * 0.15, w * 0.45, h * 0.60, (30, 25)),
        (FOREST, 1.0, w * 0.45, h * 0.55, w * 0.40, h * 0.50, (-30, -20)),
    )
    out = [f'<filter id="{gid}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="70"/></filter>']
    out.append(f'<g filter="url(#{gid})">')
    for color, op, cx, cy, rx, ry, (dx, dy) in blobs:
        out.append(
            f'<ellipse cx="{cx:.0f}" cy="{cy:.0f}" rx="{rx:.0f}" ry="{ry:.0f}" fill="{color}" opacity="{op}">'
            f'<animateTransform attributeName="transform" type="translate" values="0 0;{dx} {dy};0 0"'
            f' dur="{dur}s" repeatCount="indefinite" calcMode="spline" keySplines=".45 0 .55 1;.45 0 .55 1"/></ellipse>'
        )
    out.append("</g>")
    return "".join(out)


def text_width(s: str, font: str, size: float, ls: float = 0.0) -> float:
    if font in DISPLAY or font == "P":
        return shaped(s, font, size, 0, 0, ls)[1]
    return measure(s, font, size, ls)
