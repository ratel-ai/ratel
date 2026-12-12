"""The Ratel brand for the README's images, as ratel.sh draws it: the palette and Acid Grotesk,
the display face of the site's headlines.

Acid Grotesk is a licensed font, so its file never enters this repository: the images carry
its glyphs as vector outlines, shaped with HarfBuzz (kerning included). The build reads the font
from a ratel-websites checkout: `RATEL_WEBSITES` (default: `../ratel-websites`, next to this
repository).
"""

from __future__ import annotations

import io
import os
from dataclasses import dataclass
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from kit import FONTS, ROOT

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
