"""The README's hero, for GitHub's dark and light themes: the badger mark, the eyebrow, an Acid
Grotesk headline with "better" in Geist Pixel, and a field of dots on either side."""

from __future__ import annotations

import random

from brand import shaped
from kit import Svg, Theme, badger, measure

HEADLINE = 68
TRACK = -0.03 * HEADLINE


def _ag(svg: Svg, x: float, y: float, s: str, fill: str, size: float = HEADLINE) -> float:
    """Acid Grotesk, drawn as outlines; returns the advance."""
    d, adv = shaped(s, "AG", size, x, y, -0.03 * size)
    svg.add(f'<path d="{d}" fill="{fill}"/>')
    return adv


def _dots(svg: Svg, t: Theme, w: int, h: int) -> None:
    """A dot field at the sides, fading towards the text; a few dots light up now and then."""
    rnd = random.Random(7)
    dots: list[str] = []
    twinkle: list[str] = []
    for gy in range(14, h, 18):
        for gx in range(14, w, 18):
            o = max(0.0, min(1.0, (abs(gx - w / 2) - 300) / 150)) * (1 - abs(gy - h / 2) / (h / 2) * 0.55)
            if o < 0.05:
                continue
            if rnd.random() < 0.06:
                twinkle.append(
                    f'<rect x="{gx - 1.5}" y="{gy - 1.5}" width="3" height="3" fill="{t.accent}" opacity="0">'
                    f'<animate attributeName="opacity" values="0;{0.25 + o * 0.6:.2f};0" dur="3s"'
                    f' begin="{rnd.uniform(0, 6):.2f}s" repeatCount="indefinite"/></rect>'
                )
            dots.append(f'<rect x="{gx - 1}" y="{gy - 1}" width="2" height="2" opacity="{o * 0.55:.2f}"/>')
    svg.add(f'<g fill="{t.muted}">{"".join(dots)}</g>{"".join(twinkle)}')


def hero(t: Theme) -> str:
    w, h = 960, 384
    svg = Svg(w, h, "Ratel, the continuous improvement platform for AI agents: from real runs to better agents")
    _dots(svg, t, w, h)
    # Each line rises into place once; without CSS animation, everything simply shows.
    svg.css.append(
        ".up{animation:up .9s cubic-bezier(.22,1,.36,1) both}"
        "@keyframes up{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}"
        ".px{animation:px 4.5s steps(1) infinite}"
        "@keyframes px{0%,100%{opacity:1}3%{opacity:.25}6%{opacity:1}}"
        "@media (prefers-reduced-motion:reduce){.up,.px{animation:none}}"
    )

    # The mark and the wordmark
    word = shaped("Ratel", "AG", 32, 0, 0, -0.96)[1]
    mark_w = 62
    x0 = (w - (mark_w + 12 + word)) / 2
    svg.add('<g class="up" style="animation-delay:.05s">')
    svg.add(badger(x0, 30, mark_w, t.brand))
    _ag(svg, x0 + mark_w + 12, 58, "Ratel", t.fg, 32)
    svg.add("</g>")

    svg.add('<g class="up" style="animation-delay:.2s">')
    svg.text(w / 2, 114, "THE CONTINUOUS IMPROVEMENT PLATFORM FOR AI AGENTS", "MM", 13, t.accent_text, "middle", 2.4)
    svg.add("</g>")

    line1 = shaped("From real runs", "AG", HEADLINE, 0, 0, TRACK)[1]
    svg.add('<g class="up" style="animation-delay:.35s">')
    _ag(svg, (w - line1) / 2, 194, "From real runs", t.fg)
    svg.add("</g>")

    # "to better agents.": "better" in the pixel face, one letter at a time so each can flicker.
    px = HEADLINE * 1.02
    wa = shaped("to ", "AG", HEADLINE, 0, 0, TRACK)[1]
    wb = measure("better", "P", px, -0.5)
    wc = shaped(" agents.", "AG", HEADLINE, 0, 0, TRACK)[1]
    x = (w - (wa + wb + wc)) / 2
    svg.add('<g class="up" style="animation-delay:.5s">')
    _ag(svg, x, 266, "to ", t.fg)
    bx = x + wa
    for i, ch in enumerate("better"):
        svg.text(bx, 266, ch, "P", px, t.accent_text, ls=-0.5,
                 extra=f' class="px" style="animation-delay:{1.6 + i * 0.09:.2f}s"')
        bx += measure(ch, "P", px, -0.5)
    _ag(svg, x + wa + wb, 266, " agents.", t.fg)
    svg.add("</g>")

    svg.add('<g class="up" style="animation-delay:.7s">')
    svg.text(w / 2, 320, "See what your agent gets wrong in production, and the exact change", "G", 19, t.muted, "middle")
    svg.text(w / 2, 347, "that fixes it, found in the traces you already send.", "G", 19, t.muted, "middle")
    svg.add("</g>")
    return svg.render()
