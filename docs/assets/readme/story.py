"""The README's hero and its four story panels, in the look of ratel.sh: forest panels, Acid
Grotesk headlines with one Geist Pixel word, the engraved badgers, and line drawings in cream
with coral for what matters (the use-case visuals of the site).

The panels tell the loop in four beats: agents fail quietly (tangled), Ratel finds what breaks
(searching), it builds the fix and tests it (construction), and the agent gets better
(celebration). The runs, tools and numbers in them are examples.

Each element's own attributes give the finished frame; SMIL animates from there, so a viewer
that does not play SVG animation still shows the whole picture.
"""

from __future__ import annotations

import random
from collections.abc import Callable

from brand import (
    BASE,
    BASE_DEEP,
    CORAL,
    CREAM,
    GREEN,
    Run,
    badger,
    badger_width,
    close_panel,
    eyebrow,
    flow_gradient,
    headline,
    panel,
    paragraph,
    text_width,
)
from kit import BADGER, Svg, shown, tl, tl_move

W, H = 960, 440
DUR = 10.0
OUT_AT = 9.3
PAD = 24
INSET_W = 456


def _bob(dy: float = 1.6, period: float = 1.4) -> str:
    """A small idle motion for a badger: it breathes."""
    return (
        f'<animateTransform attributeName="transform" type="translate" values="0 0;0 {-dy};0 0" dur="{period}s"'
        ' repeatCount="indefinite" calcMode="spline" keySplines=".45 0 .55 1;.45 0 .55 1"/>'
    )


def _inset(svg: Svg, x: float) -> None:
    """The dark well that holds a visual, as on the use-case panels of ratel.sh."""
    svg.add(
        f'<rect x="{x}" y="{PAD}" width="{INSET_W}" height="{H - 2 * PAD}" rx="18" fill="{BASE_DEEP}"'
        f' fill-opacity=".7" stroke="{CREAM}" stroke-opacity=".1"/>'
    )
    dots = []
    for gy in range(PAD + 14, H - PAD, 16):
        for gx in range(int(x) + 14, int(x + INSET_W), 16):
            dots.append(f'<rect x="{gx}" y="{gy}" width="1.4" height="1.4"/>')
    svg.add(f'<g fill="{CREAM}" fill-opacity=".07">{"".join(dots)}</g>')


def _copy(svg: Svg, x: float, step: str, title: list[list[Run]], body: list[str], foot: str) -> None:
    """The words of a panel: an eyebrow, a headline, a short paragraph and where it lives."""
    lines = len(title)
    top = (H - (38 + lines * 46 + 22 + len(body) * 25 + 34)) / 2 + 12
    eyebrow(svg, x, top, step)
    headline(svg, x, top + 52, title, 40, 46)
    y = top + 52 + (lines - 1) * 46 + 40
    paragraph(svg, x, y, body, 16, CREAM, 25, 0.62)
    svg.text(x, y + len(body) * 25 + 22, foot, "MM", 11, CREAM, ls=1.6, extra=' fill-opacity=".38"')


def _tag(svg: Svg, x: float, y: float, w: float, s: str, color: str = CORAL) -> None:
    svg.add(
        f'<rect x="{x}" y="{y}" width="{w}" height="28" rx="14" fill="{BASE}" stroke="{color}" stroke-opacity=".55"/>'
    )
    svg.text(x + w / 2, y + 18.5, s, "M", 12, color, "middle")


# ---------------------------------------------------------------------------------------------
# Hero


def hero() -> str:
    w, h = 960, 480
    svg = Svg(w, h, "Ratel, the continuous improvement layer for AI agents. From real runs to better agents.")
    panel(svg, w, h, "hp", fill=BASE)
    svg.add(flow_gradient(w, h, "hf"))
    svg.add(
        f'<defs><linearGradient id="hfade" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="{BASE}"'
        f' stop-opacity=".15"/><stop offset=".55" stop-color="{BASE}" stop-opacity="0"/>'
        f'<stop offset="1" stop-color="{BASE}" stop-opacity=".75"/></linearGradient>'
        f'<linearGradient id="hleft" x1="0" x2="1"><stop offset="0" stop-color="{BASE}" stop-opacity=".55"/>'
        f'<stop offset=".6" stop-color="{BASE}" stop-opacity="0"/></linearGradient></defs>'
    )
    svg.add(f'<rect width="{w}" height="{h}" fill="url(#hfade)"/><rect width="{w}" height="{h}" fill="url(#hleft)"/>')

    # The waving badger, standing on the bottom edge
    bh = 410
    bw = badger_width("waving", bh)
    svg.add(f"<g>{_bob(1.2, 2.4)}{badger('waving', w - bw - 46, h - bh + 18, bh)}</g>")

    x = 56
    k = 34 / 552
    svg.add(f'<path transform="translate({x} 46) scale({k:.4f})" d="{BADGER}" fill="{CREAM}"/>')
    headline(svg, x + 44, 66, [[Run("Ratel", "AG", CREAM)]], 24, 0)

    eyebrow(svg, x, 160, "The continuous improvement layer for AI agents", CREAM)
    headline(
        svg,
        x,
        232,
        [[Run("From real runs")], [Run("to "), Run("better", "P", CORAL), Run(" agents.")]],
        64,
        66,
    )
    # A pixel cursor after the line, blinking like a prompt
    end = 56 + text_width("to ", "AG", 64, -1.92) + text_width("better", "P", 65.3, -0.3)
    end += text_width(" agents.", "AG", 64, -1.92) + 8
    svg.add(
        f'<rect x="{end:.1f}" y="{298 - 44}" width="14" height="46" fill="{CORAL}">'
        '<animate attributeName="opacity" values="1;1;0;0" keyTimes="0;.5;.5;1" dur="1.1s" repeatCount="indefinite"/>'
        "</rect>"
    )
    paragraph(
        svg,
        x,
        352,
        ["Ratel reads your agent's traces, finds what breaks,", "and hands you the fix, tested on your own runs."],
        18,
        CREAM,
        28,
        0.78,
    )
    close_panel(svg, w, h, "hp", border_opacity=0.14)
    return svg.render()


# ---------------------------------------------------------------------------------------------
# 0. Agents fail quietly


def story_quiet() -> str:
    svg = Svg(W, H, "Agents fail quietly: a tool times out, a user asks twice, the agent gives up")
    panel(svg, W, H, "p0")
    ix = PAD
    _inset(svg, ix)
    bh = 232
    bw = badger_width("tangled", bh)
    bx, by = ix + (INSET_W - bw) / 2, H - PAD - bh - 18
    svg.add(f"<g>{_bob(1.2, 1.8)}{badger('tangled', bx, by, bh)}</g>")

    # What the traces say, and nobody reads: tags that come and go around the badger.
    tags = (
        ("timeout after 10 s", ix + 26, 46, 0.4),
        ("503", ix + 196, 46, 1.6),
        ("gave up", ix + 262, 46, 2.8),
        ("asked again", ix + 70, 88, 4.0),
        ("“Sorry, I can't find that.”", ix + 186, 88, 5.2),
    )
    for s, x, y, at in tags:
        tw = text_width(s, "M", 12) + 26
        svg.add(f'<g>{tl("opacity", [(0, 1), (at, 0.25), (at + 0.3, 1), (at + 2.6, 1), (at + 3.0, 0.25)], DUR)}')
        _tag(svg, x, y, tw, s)
        svg.add("</g>")

    _copy(
        svg,
        ix + INSET_W + 44,
        "The problem",
        [[Run("Agents fail")], [Run("quietly.", "P", CORAL)]],
        [
            "A tool times out. A user asks twice. The agent",
            "says sorry and gives up. It's all in your traces,",
            "and nobody has time to read them.",
        ],
        "ALL OF IT IN YOUR TRACES",
    )
    close_panel(svg, W, H, "p0")
    return svg.render()


# ---------------------------------------------------------------------------------------------
# 1. Find: the badger sniffs along the trail of runs; what breaks becomes a ranked list.

TRAIL_FAILS = (2, 6, 9)
ISSUES = (("01", "lookup_order times out", "+6"), ("02", "users ask twice", "+3"), ("03", "a tool nobody calls", "+1"))


def story_find() -> str:
    svg = Svg(W, H, "Ratel sniffs out what breaks: it reads the runs, finds the failures and ranks them")
    panel(svg, W, H, "p1")
    ix = W - PAD - INSET_W
    _inset(svg, ix)

    bh = 150
    bw = badger_width("searching", bh)
    bx, by = ix + 14, H - PAD - bh - 14
    svg.add(f"<g>{_bob(1.4, 1.1)}{badger('searching', bx, by, bh)}</g>")

    # The trail of runs ahead of its nose
    ty = by + bh - 20
    nodes = [(bx + bw + 14 + i * 15, ty) for i in range(12)]
    svg.add(
        f'<path d="M{nodes[0][0]} {ty}H{nodes[-1][0]}" stroke="{CREAM}" stroke-opacity=".18" stroke-dasharray="2 4"/>'
    )
    reveal_from, reveal_to = 0.3, 2.6
    for i, (x, y) in enumerate(nodes):
        at = reveal_from + i / len(nodes) * (reveal_to - reveal_from)
        bad = i in TRAIL_FAILS
        svg.add(
            f'<circle cx="{x}" cy="{y}" r="{5 if bad else 3.5}" fill="{CORAL if bad else CREAM}"'
            f' fill-opacity="{0.95 if bad else 0.35}">{shown(at, OUT_AT, DUR, 0.2)}</circle>'
        )
        if bad:
            svg.add(
                f'<circle cx="{x}" cy="{y}" r="5" fill="none" stroke="{CORAL}" stroke-width="1.4">'
                f'{tl("r", [(at, 5), (at + 0.8, 18)], DUR)}'
                f'{tl("opacity", [(0, 0), (at, 0.9), (at + 0.8, 0)], DUR)}</circle>'
            )

    # Ranked: three issues, worst first
    tx, tw, th = ix + 24, 300, 40
    tys = (52, 102, 152)
    for k, ((num, label, pts), fail) in enumerate(zip(ISSUES, TRAIL_FAILS, strict=True)):
        y = tys[k]
        at = 3.2 + k * 0.5
        nx, ny = nodes[fail]
        d = f"M{nx} {ny - 6}C{nx} {ny - 80} {tx + tw + 40} {y + th / 2} {tx + tw} {y + th / 2}"
        svg.add(
            f'<path d="{d}" stroke="{CORAL}" stroke-opacity=".85" stroke-width="1.4" stroke-dasharray="400"'
            f' stroke-dashoffset="0">{tl("stroke-dashoffset", [(at - 0.6, 400), (at, 0)], DUR)}'
            f"{shown(at - 0.6, OUT_AT, DUR, 0.1)}</path>"
        )
        svg.add(f"<g>{shown(at, OUT_AT, DUR)}<g>{tl_move([(at, (-10, 0)), (at + 0.4, (0, 0))], DUR)}")
        svg.add(
            f'<rect x="{tx}" y="{y}" width="{tw}" height="{th}" rx="12" fill="{BASE}" stroke="{CREAM}"'
            ' stroke-opacity=".14"/>'
        )
        svg.text(tx + 14, y + 26, num, "P", 16, CORAL)
        svg.text(tx + 44, y + 25, label, "M", 13, CREAM)
        svg.text(tx + tw - 14, y + 26, pts, "P", 16, CORAL, "end")
        svg.add("</g></g>")

    _copy(
        svg,
        56,
        "01 · Find",
        [[Run("Ratel sniffs out")], [Run("what "), Run("breaks.", "P", CORAL)]],
        [
            "It reads the traces your agent already sends,",
            "finds the failures, and ranks them by what",
            "they cost you. Worst first.",
        ],
        "AGENT HEALTH",
    )
    close_panel(svg, W, H, "p1")
    return svg.render()


# ---------------------------------------------------------------------------------------------
# 2. Fix: the fix is replayed on past runs, and the failing ones turn.


def story_fix() -> str:
    svg = Svg(W, H, "Ratel builds the fix and tests it on your past runs: 34 of 48 passed before, 46 after")
    panel(svg, W, H, "p2")
    ix = PAD
    _inset(svg, ix)

    bh = 300
    bw = badger_width("construction", bh)
    svg.add(f"<g>{_bob(1.2, 1.9)}{badger('construction', ix + INSET_W - bw - 6, H - PAD - bh - 2, bh)}</g>")

    gx, gy, cell, gap, cols, rows = ix + 30, 92, 18, 7, 8, 6
    svg.text(gx, 70, "REPLAYED ON 48 PAST RUNS", "MM", 11, CREAM, ls=1.6, extra=' fill-opacity=".45"')
    rnd = random.Random(5)
    fails = set(rnd.sample(range(cols * rows), 14))
    still = set(rnd.sample(sorted(fails), 2))
    sweep_from, sweep_to = 1.2, 4.2
    for n in range(cols * rows):
        r, c = divmod(n, cols)
        x, y = gx + c * (cell + gap), gy + r * (cell + gap)
        flip = sweep_from + n / (cols * rows) * (sweep_to - sweep_from)
        # Each run takes its result as the replay reaches it: 46 pass, 2 still fail.
        before = CORAL if n in fails else CREAM
        after = CORAL if n in still else GREEN
        op_before = 1 if n in fails else 0.3
        svg.add(
            f'<rect x="{x}" y="{y}" width="{cell}" height="{cell}" rx="4" fill="{after}">'
            f'{tl("fill", [(flip, before), (flip + 0.15, after), (OUT_AT, after), (DUR, before)], DUR)}'
            f'{tl("fill-opacity", [(flip, op_before), (flip + 0.15, 1), (OUT_AT, 1), (DUR, op_before)], DUR)}</rect>'
        )
        if n in fails and n not in still:
            svg.add(
                f'<rect x="{x - 3}" y="{y - 3}" width="{cell + 6}" height="{cell + 6}" rx="6" fill="none"'
                f' stroke="{GREEN}" opacity="0">{tl("opacity", [(flip, 0.9), (flip + 0.6, 0)], DUR)}</rect>'
            )

    ly = gy + rows * (cell + gap) + 40
    w34 = text_width("34", "P", 48)
    ax = gx + w34 + 14
    after_x = ax + 36
    svg.text(gx, ly, "BEFORE", "MM", 11, CREAM, ls=1.6, extra=' fill-opacity=".45"')
    svg.text(gx, ly + 46, "34", "P", 48, CREAM, extra=' fill-opacity=".55"')
    svg.add(
        f'<path d="M{ax:.1f} {ly + 30}h22m-6-6 6 6-6 6" stroke="{CREAM}" stroke-opacity=".45" stroke-width="1.5"'
        ' fill="none" stroke-linecap="round" stroke-linejoin="round"/>'
    )
    svg.text(after_x, ly, "AFTER", "MM", 11, CREAM, ls=1.6, extra=' fill-opacity=".45"')
    svg.add(f"<g>{shown(sweep_to, OUT_AT, DUR)}")
    svg.text(after_x, ly + 46, "46", "P", 48, GREEN)
    svg.add("</g>")
    svg.text(after_x + text_width("46", "P", 48) + 4, ly + 46, "/48", "P", 22, CREAM, extra=' fill-opacity=".45"')

    _copy(
        svg,
        ix + INSET_W + 44,
        "02 · Fix",
        [[Run("It builds the "), Run("fix,", "P", CORAL)], [Run("and tests it on")], [Run("your real runs.")]],
        [
            "A sharper tool description, a retry, a tool",
            "to retire. Each fix is replayed on your past",
            "runs before you ship it.",
        ],
        "FIXES · EVALS",
    )
    close_panel(svg, W, H, "p2")
    return svg.render()


# ---------------------------------------------------------------------------------------------
# 3. Better: each fix that ships lifts the score; the badger celebrates.

SCORES = (64, 66, 65, 74, 76, 84, 85, 91)


def story_better() -> str:
    svg = Svg(W, H, "Every run makes it better: the agent's health climbs from 64 to 91 as fixes ship")
    panel(svg, W, H, "p3")
    ix = W - PAD - INSET_W
    _inset(svg, ix)

    bh = 290
    bw = badger_width("celebration", bh)
    svg.add(f"<g>{_bob(2.4, 0.9)}{badger('celebration', ix + INSET_W - bw - 4, H - PAD - bh - 4, bh)}</g>")

    # The score, climbing
    cx0, cx1, cy0, cy1 = ix + 34, ix + 250, 150, 340
    draw_from, draw_to = 0.6, 5.0

    def px(i: int) -> float:
        return cx0 + i * (cx1 - cx0) / (len(SCORES) - 1)

    def py(v: float) -> float:
        return cy1 - (v - 60) / 35 * (cy1 - cy0)

    for v in (60, 70, 80, 90):
        svg.add(f'<path d="M{cx0} {py(v):.1f}H{cx1}" stroke="{CREAM}" stroke-opacity=".08"/>')
    pts = [(px(i), py(v)) for i, v in enumerate(SCORES)]
    line = "M" + " L".join(f"{x:.1f} {y:.1f}" for x, y in pts)
    svg.add(
        f'<defs><linearGradient id="ar" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="{CORAL}"'
        f' stop-opacity=".35"/><stop offset="1" stop-color="{CORAL}" stop-opacity="0"/></linearGradient>'
        f'<clipPath id="rv"><rect x="{cx0 - 8}" y="0" width="{cx1 - cx0 + 16}" height="{H}">'
        f'{tl("width", [(draw_from, 0), (draw_to, cx1 - cx0 + 16), (OUT_AT, cx1 - cx0 + 16), (DUR, 0)], DUR)}'
        "</rect></clipPath></defs>"
    )
    svg.add(f'<g clip-path="url(#rv)"><path d="{line} L{cx1} {cy1} L{cx0} {cy1}Z" fill="url(#ar)"/>')
    svg.add(f'<path d="{line}" stroke="{CORAL}" stroke-width="2" stroke-linejoin="round" fill="none"/>')
    for i, (x, y) in enumerate(pts):
        last = i == len(pts) - 1
        svg.add(
            f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{6 if last else 3.5}" fill="{CORAL if last else CREAM}"'
            f' fill-opacity="{0.95 if last else 0.4}"/>'
        )
    svg.add("</g>")

    svg.text(cx0, 70, "AGENT HEALTH", "MM", 11, CREAM, ls=1.6, extra=' fill-opacity=".45"')
    steps = ((0, 64), (3, 74), (5, 84), (7, 91))
    for k, (i, v) in enumerate(steps):
        a = draw_from + (px(i) - cx0) / (cx1 - cx0) * (draw_to - draw_from) if k else 0.0
        b = (
            draw_from + (px(steps[k + 1][0]) - cx0) / (cx1 - cx0) * (draw_to - draw_from)
            if k + 1 < len(steps)
            else OUT_AT
        )
        last = k == len(steps) - 1
        svg.add(f'<g opacity="{1 if last else 0}">{shown(a, b, DUR, 0.02)}')
        svg.text(cx0 - 3, 124, str(v), "P", 54, CORAL if last else CREAM)
        svg.add("</g>")
    svg.add(f"<g>{shown(draw_to, OUT_AT, DUR)}")
    svg.text(cx0 + 92, 122, "+27 in 8 weeks", "M", 12, GREEN)
    svg.add("</g>")

    # Confetti in the brand's colors, falling for good
    rnd = random.Random(9)
    bits = []
    for _ in range(26):
        x = rnd.uniform(ix + 200, ix + INSET_W - 20)
        size = rnd.choice((3, 4, 5))
        color = rnd.choice((CORAL, CORAL, CREAM, "#f4a261"))
        delay = rnd.uniform(0, 4)
        fall = rnd.uniform(3.2, 5.0)
        bits.append(
            f'<rect x="{x:.0f}" y="{PAD + 10}" width="{size}" height="{size}" fill="{color}" opacity="0">'
            f'<animateTransform attributeName="transform" type="translate" values="0 0;{rnd.uniform(-20, 20):.0f} 300"'
            f' dur="{fall:.1f}s" begin="{delay:.1f}s" repeatCount="indefinite"/>'
            f'<animate attributeName="opacity" values="0;.9;.9;0" keyTimes="0;.1;.7;1" dur="{fall:.1f}s"'
            f' begin="{delay:.1f}s" repeatCount="indefinite"/></rect>'
        )
    svg.add("".join(bits))

    _copy(
        svg,
        56,
        "03 · Better",
        [[Run("Every run makes")], [Run("your agent "), Run("better.", "P", CORAL)]],
        [
            "Ship the fix. New runs come in, Ratel reads",
            "them again, and the score climbs. Round",
            "after round.",
        ],
        "SHIP",
    )
    close_panel(svg, W, H, "p3")
    return svg.render()


STORY: dict[str, Callable[[], str]] = {
    "hero": hero,
    "story-quiet": story_quiet,
    "story-find": story_find,
    "story-fix": story_fix,
    "story-better": story_better,
}
