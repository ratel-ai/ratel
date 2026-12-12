"""The README's three scenes, each a short loop that tells one moment of what Ratel does:
it finds what goes wrong, it hands you the fix tested on past runs, and the agent gets better
every round. They are illustrations: the runs, the tool and the numbers are examples.

Each element's own attributes give the finished frame, and SMIL animates from there, so a viewer
that does not play SVG animation still shows the whole picture.
"""

from __future__ import annotations

import random
from collections.abc import Callable
from dataclasses import dataclass
from itertools import pairwise

from kit import Svg, Theme, icon, measure, shown, tl, tl_move

DUR = 10.0  # every scene loops every 10 s
OUT_AT = 9.3  # and fades out from here


def _eyebrow(svg: Svg, x: float, y: float, s: str, t: Theme, anchor: str = "start") -> None:
    svg.text(x, y, s, "MM", 12, t.muted, anchor, 1.4)


def _pill(svg: Svg, x: float, y: float, s: str, fill: str, fg: str, size: float = 12) -> float:
    """A rounded label at (x, y) top-left; returns its width."""
    w = measure(s, "MM", size) + 18
    svg.add(f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="22" rx="11" fill="{fill}"/>')
    svg.text(x + 9, y + 15, s, "MM", size, fg)
    return w


# ---------------------------------------------------------------------------------------------
# 1. Find: runs stream in, a scan finds the failures, and they become ranked issues.


@dataclass(frozen=True)
class Run:
    id: str
    steps: str  # m: a model call, t: a tool call, x: a tool call that failed
    status: str
    issue: int | None = None  # the issue card it feeds, if any


RUNS = (
    Run("#4f2a", "mtmtm", "done"),
    Run("#7c10", "mxmxm", "gave up", 0),
    Run("#a3e9", "mtm", "done"),
    Run("#19bd", "mtmtmtm", "done"),
    Run("#c072", "mxxm", "gave up", 0),
    Run("#5d4e", "mtm", "asked again", 1),
    Run("#e81f", "mtmtm", "done"),
    Run("#3b66", "mxm", "retried", 0),
    Run("#90ad", "mtmm", "asked again", 1),
)

ISSUES = (
    ("lookup_order times out", "3 of 9 runs; the agent gave up in 2", "+6 pts"),
    ("Users have to ask twice", "2 of 9 runs; the first answer missed", "+3 pts"),
    ("export_report is never called", "an unused tool, in every prompt", "+1 pt"),
)


def scene_find(t: Theme) -> str:
    w, h = 960, 440
    svg = Svg(w, h, "Ratel reads your agent's runs, finds the failures and ranks them as issues, worst first")
    _eyebrow(svg, 24, 32, "YOUR AGENT'S RUNS", t)
    _eyebrow(svg, 568, 32, "WHAT GOES WRONG, WORST FIRST", t)

    row_x, row_w, row_h, gap = 24, 500, 32, 40
    scan_from, scan_to = 1.9, 3.5
    issue_at = (4.4, 4.9, 5.4)
    card_x, card_w, card_h = 568, 368, 84
    card_y = (52, 148, 244)

    # Rows: each slides in, then its failed calls light up when the scan passes them.
    for i, r in enumerate(RUNS):
        y = 48 + i * gap
        enter = 0.2 + i * 0.14
        svg.add(f'<g>{shown(enter, OUT_AT, DUR)}')
        svg.add(f'<g>{tl_move([(enter, (-14, 0)), (enter + 0.4, (0, 0))], DUR)}')
        bad = r.status != "done"
        svg.add(f'<rect x="{row_x}" y="{y}" width="{row_w}" height="{row_h}" rx="9" fill="{t.card}" stroke="{t.border}"/>')
        if bad:
            lit = 3.6 + i * 0.05
            svg.add(
                f'<rect x="{row_x}" y="{y}" width="{row_w}" height="{row_h}" rx="9" fill="{t.accent}" fill-opacity=".08"'
                f' stroke="{t.accent}" stroke-opacity=".6">{shown(lit, OUT_AT, DUR)}</rect>'
            )
        svg.text(row_x + 12, y + 21, r.id, "M", 12, t.muted)
        bx = row_x + 66
        for s in r.steps:
            fill = {"m": t.line, "t": t.muted, "x": t.accent}[s]
            svg.add(f'<rect x="{bx}" y="{y + 8}" width="16" height="16" rx="4" fill="{fill}"/>')
            if s == "x":
                hit = scan_from + (bx - row_x) / row_w * (scan_to - scan_from)
                svg.add(
                    f'<rect x="{bx - 4}" y="{y + 4}" width="24" height="24" rx="7" stroke="{t.accent}" stroke-width="1.5"'
                    f'>{shown(hit, OUT_AT, DUR, 0.15)}</rect>'
                )
            bx += 22
        color = t.good if not bad else t.accent_text
        svg.text(row_x + row_w - 14, y + 21, r.status, "M", 12, color, "end")
        svg.add("</g></g>")

    # The scan
    svg.add(
        f'<defs><linearGradient id="scan" x1="0" x2="1"><stop offset="0" stop-color="{t.accent}" stop-opacity="0"/>'
        f'<stop offset="1" stop-color="{t.accent}" stop-opacity=".28"/></linearGradient></defs>'
    )
    top, bottom = 44, 48 + (len(RUNS) - 1) * gap + row_h + 4
    svg.add(
        f'<g opacity="0">{shown(scan_from - 0.1, scan_to, DUR, 0.2)}'
        f'{tl_move([(scan_from, (0, 0)), (scan_to, (row_w, 0))], DUR)}'
        f'<rect x="{row_x - 48}" y="{top}" width="48" height="{bottom - top}" fill="url(#scan)"/>'
        f'<rect x="{row_x - 2}" y="{top}" width="2.5" height="{bottom - top}" rx="1" fill="{t.accent}"/></g>'
    )

    # Threads from the failing runs to their issue
    for i, r in enumerate(RUNS):
        if r.issue is None:
            continue
        y0 = 48 + i * gap + row_h / 2
        y1 = card_y[r.issue] + card_h / 2
        x0, x1 = row_x + row_w, card_x
        d = f"M{x0} {y0}C{x0 + 26} {y0} {x1 - 26} {y1} {x1} {y1}"
        start = issue_at[r.issue] - 0.45
        svg.add(
            f'<path d="{d}" stroke="{t.accent}" stroke-width="1.5" stroke-dasharray="120" stroke-dashoffset="0"'
            f' opacity=".7">{tl("stroke-dashoffset", [(start, 120), (start + 0.5, 0)], DUR)}'
            f"{shown(start, OUT_AT, DUR, 0.1)}</path>"
        )

    # Issue cards
    for k, (title, sub, worth) in enumerate(ISSUES):
        y = card_y[k]
        a = issue_at[k]
        svg.add(f'<g>{shown(a, OUT_AT, DUR)}<g>{tl_move([(a, (0, 10)), (a + 0.45, (0, 0))], DUR)}')
        svg.add(f'<rect x="{card_x}" y="{y}" width="{card_w}" height="{card_h}" rx="14" fill="{t.card}" stroke="{t.border}"/>')
        svg.text(card_x + 18, y + 50, f"0{k + 1}", "P", 30, t.accent_text)
        svg.text(card_x + 70, y + 36, title, "GM", 16, t.fg, ls=-0.2)
        svg.text(card_x + 70, y + 58, sub, "G", 13, t.muted)
        pw = measure(worth, "MM", 12) + 18
        _pill(svg, card_x + card_w - pw - 14, y + 12, worth, t.accent, t.on_accent)
        svg.add("</g></g>")

    # The score these issues cost
    sy = 356
    svg.add(f'<g>{shown(6.1, OUT_AT, DUR)}')
    svg.add(f'<rect x="{card_x}" y="{sy}" width="{card_w}" height="72" rx="14" fill="none" stroke="{t.border}" stroke-dasharray="4 5"/>')
    _eyebrow(svg, card_x + 18, sy + 28, "AGENT HEALTH", t)
    svg.text(card_x + 18, sy + 58, "82", "P", 30, t.fg)
    svg.text(card_x + 64, sy + 57, "/100 today", "G", 14, t.muted)
    svg.text(card_x + card_w - 18, sy + 28, "if you fix these", "G", 13, t.muted, "end")
    svg.text(card_x + card_w - 18, sy + 58, "92", "P", 30, t.good, "end")
    svg.add("</g>")
    return svg.render()


# ---------------------------------------------------------------------------------------------
# 2. Fix: the change writes itself, past runs replay with it, and a pull request opens.

DIFF = (
    (" ", "tools/lookup_order.ts"),
    ("-", 'description: "Look up an order."'),
    ("+", 'description: "Look up an order by its id,'),
    ("+", '  such as ORD-12345. It can take 10 s."'),
    ("+", 'retry: { on: "timeout", times: 2 }'),
)


def _cursor(x: float, y: float, fg: str, stroke: str) -> str:
    return (
        f'<path transform="translate({x} {y})" d="M0 0L0 17L4.6 12.8L7.6 19.4L10.6 18L7.6 11.6L13.4 11.4Z"'
        f' fill="{fg}" stroke="{stroke}" stroke-width="1.2" stroke-linejoin="round"/>'
    )


def scene_fix(t: Theme) -> str:
    w, h = 960, 440
    svg = Svg(w, h, "Ratel drafts the fix, replays it on 48 past runs, and checks the pull request")
    # The fix
    cx, cy, cw, ch = 24, 48, 520, 232
    _eyebrow(svg, cx, 32, "THE FIX, DRAFTED", t)
    svg.add(f'<rect x="{cx}" y="{cy}" width="{cw}" height="{ch}" rx="14" fill="{t.card}" stroke="{t.border}"/>')
    svg.add(icon("fix", cx + 28, cy + 30, 18, t.accent_text))
    svg.text(cx + 46, cy + 35, "For issue 01: lookup_order times out", "GM", 15, t.fg)
    svg.add(f'<path d="M{cx} {cy + 56}H{cx + cw}" stroke="{t.border}"/>')
    for i, (sign, code) in enumerate(DIFF):
        y = cy + 76 + i * 30
        start = 0.5 + i * 0.55
        if sign != " ":
            bg = t.accent if sign == "-" else t.good
            svg.add(
                f'<rect x="{cx + 1}" y="{y}" width="{cw - 2}" height="26" fill="{bg}" fill-opacity=".12">'
                f"{shown(start, OUT_AT, DUR, 0.2)}</rect>"
            )
        color = {" ": t.muted, "-": t.accent_text, "+": t.good}[sign]
        text_w = measure(f"{sign} {code}", "M", 13) + 4
        svg.add(
            f'<clipPath id="ln{i}"><rect x="{cx + 14}" y="{y}" width="{text_w:.1f}" height="26">'
            f'{tl("width", [(start, 0), (start + 0.5, text_w)], DUR)}</rect></clipPath>'
        )
        svg.add(f'<g clip-path="url(#ln{i})">{shown(start, OUT_AT, DUR, 0.05)}')
        svg.text(cx + 16, y + 18, f"{sign} {code}", "M", 13, color)
        svg.add("</g>")

    # Copy the prompt: a cursor comes and clicks.
    by, bw = cy + ch + 20, 330
    svg.add(f'<g>{shown(3.3, OUT_AT, DUR)}')
    svg.add(
        f'<rect x="{cx}" y="{by}" width="{bw}" height="42" rx="11" fill="{t.accent}">'
        f'{tl("fill-opacity", [(4.1, 1), (4.2, 0.75), (4.4, 1)], DUR)}</rect>'
    )
    copy = icon("copy", cx + 26, by + 21, 17, t.on_accent)
    svg.add(f'<g opacity="0">{shown(3.3, 4.25, DUR, 0.05)}{copy}')
    svg.text(cx + 44, by + 26, "Copy the prompt for your coding agent", "GM", 14, t.on_accent)
    svg.add("</g>")
    svg.add(f'<g>{shown(4.25, OUT_AT, DUR, 0.05)}')
    svg.add(icon("test", cx + 26, by + 21, 17, t.on_accent))
    svg.text(cx + 44, by + 26, "Copied. Paste it in Claude Code", "GM", 14, t.on_accent)
    svg.add("</g>")
    svg.text(cx, by + 66, "Your coding agent makes the change. Ratel checks its pull request.", "G", 13, t.muted)
    svg.add("</g>")
    svg.add(
        f'<g opacity="0">{shown(3.4, 5.0, DUR, 0.2)}<g>'
        f"{tl_move([(3.4, (330, 70)), (4.0, (240, 22)), (4.1, (240, 22)), (4.25, (238, 20)), (4.4, (240, 22))], DUR)}"
        f"{_cursor(cx, by, t.fg if t.name == 'light' else '#ffffff', t.card)}</g></g>"
    )

    # Replay: a grid of past runs flips from failing to passing.
    gx0, gy0, cell, gap, cols, rows = 606, 60, 30, 8, 8, 6
    _eyebrow(svg, 572, 32, "REPLAYED ON 48 PAST RUNS", t)
    rnd = random.Random(11)
    fails = set(rnd.sample(range(cols * rows), 14))
    still = set(rnd.sample(sorted(fails), 2))
    sweep_from, sweep_to = 4.7, 7.0
    for n in range(cols * rows):
        r, c = divmod(n, cols)
        x, y = gx0 + c * (cell + gap), gy0 + r * (cell + gap)
        flip = sweep_from + n / (cols * rows) * (sweep_to - sweep_from)
        before = t.accent if n in fails else t.line
        after = t.accent if n in still else t.good
        svg.add(
            f'<rect x="{x}" y="{y}" width="{cell}" height="{cell}" rx="7" fill="{after}">'
            f'{tl("fill", [(flip, before), (flip + 0.12, after), (OUT_AT, after), (DUR, before)], DUR)}</rect>'
        )
    ly = gy0 + rows * (cell + gap) + 30
    _eyebrow(svg, gx0, ly, "BEFORE", t)
    svg.text(gx0, ly + 34, "34/48", "P", 30, t.fg)
    svg.add(f'<g>{shown(sweep_to + 0.1, OUT_AT, DUR)}')
    svg.add(f'<path d="M{gx0 + 116} {ly + 22}h40m-8 -7l8 7-8 7" stroke="{t.muted}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>')
    _eyebrow(svg, gx0 + 176, ly, "AFTER", t)
    svg.text(gx0 + 176, ly + 34, "46/48", "P", 30, t.good)
    svg.add("</g>")

    # Ship
    sy = 392
    svg.add(f'<g>{shown(7.6, OUT_AT, DUR)}<g>{tl_move([(7.6, (0, 8)), (8.0, (0, 0))], DUR)}')
    svg.add(f'<rect x="{cx}" y="{sy}" width="{w - 2 * cx}" height="40" rx="12" fill="{t.card}" stroke="{t.accent}" stroke-opacity=".6"/>')
    svg.add(icon("ship", cx + 26, sy + 20, 18, t.accent_text))
    svg.text(cx + 46, sy + 25, "PR #212 fix(lookup_order): clearer description, retry on timeout", "GM", 14, t.fg)
    svg.text(w - cx - 16, sy + 25, "Ratel: 46/48 runs pass, was 34/48", "G", 13, t.muted, "end")
    svg.add("</g></g>")
    return svg.render()


# ---------------------------------------------------------------------------------------------
# 3. Improve: each fix that ships lifts the health score, round after round.

SCORES = (64, 66, 65, 74, 76, 84, 85, 91)
FIXES = ((2, "fix: lookup_order retry"), (4, "fix: sharper search_docs"), (6, "retire export_report"))


def scene_improve(t: Theme) -> str:
    w, h = 960, 400
    svg = Svg(w, h, "Each fix that ships lifts the agent's health score, week after week")
    x0, x1, y0, y1 = 64, 744, 84, 324  # chart box; y0 is 100 points, y1 is 60
    draw_from, draw_to = 0.6, 6.6

    def px(i: float) -> float:
        return x0 + i * (x1 - x0) / (len(SCORES) - 1)

    def py(v: float) -> float:
        return y1 - (v - 60) / 40 * (y1 - y0)

    _eyebrow(svg, 24, 32, "AGENT HEALTH, WEEK BY WEEK", t)
    for v in (60, 70, 80, 90, 100):
        svg.add(f'<path d="M{x0} {py(v)}H{x1}" stroke="{t.border}" stroke-dasharray="2 5"/>')
        svg.text(x0 - 12, py(v) + 4, str(v), "M", 12, t.muted, "end")
    for i in range(len(SCORES)):
        svg.text(px(i), y1 + 26, f"W{i + 1}", "M", 12, t.muted, "middle")

    pts = [(px(i), py(v)) for i, v in enumerate(SCORES)]
    line = "M" + " L".join(f"{x:.1f} {y:.1f}" for x, y in pts)
    area = line + f" L{x1} {y1} L{x0} {y1}Z"
    svg.add(
        f'<defs><linearGradient id="area" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="{t.accent}"'
        f' stop-opacity=".28"/><stop offset="1" stop-color="{t.accent}" stop-opacity="0"/></linearGradient>'
        f'<clipPath id="reveal"><rect x="{x0 - 8}" y="0" width="{x1 - x0 + 16}" height="{h}">'
        f'{tl("width", [(draw_from, 0), (draw_to, x1 - x0 + 16), (OUT_AT, x1 - x0 + 16), (DUR, 0)], DUR)}'
        "</rect></clipPath></defs>"
    )

    def at(x: float) -> float:
        return draw_from + (x - x0) / (x1 - x0) * (draw_to - draw_from)

    # Fix markers, each shown as the line reaches it.
    for i, label in FIXES:
        mx = (px(i) + px(i + 1)) / 2
        a = at(mx)
        pw = measure(label, "MM", 12) + 18
        svg.add(f'<g>{shown(a, OUT_AT, DUR, 0.25)}')
        svg.add(f'<path d="M{mx} {y0 - 14}V{y1}" stroke="{t.accent}" stroke-opacity=".5" stroke-dasharray="3 4"/>')
        _pill(svg, mx - pw / 2, y0 - 38, label, t.accent, t.on_accent)
        svg.add("</g>")

    svg.add(f'<g clip-path="url(#reveal)"><path d="{area}" fill="url(#area)"/>')
    svg.add(f'<path d="{line}" stroke="{t.accent}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>')
    for x, y in pts:
        svg.add(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="3.5" fill="{t.accent}"/>')
    svg.add("</g>")

    # The head of the line
    times = ";".join(f"{at(x) / DUR:.4f}" for x, _ in pts)
    lengths = [0.0]
    for (ax, ay), (bx, by) in pairwise(pts):
        lengths.append(lengths[-1] + ((bx - ax) ** 2 + (by - ay) ** 2) ** 0.5)
    key_points = ";".join(f"{v / lengths[-1]:.4f}" for v in lengths)
    svg.add(
        f'<circle r="7" fill="{t.accent}" fill-opacity=".25" stroke="{t.accent}" stroke-width="2" opacity="0">'
        f'<animateMotion path="{line}" keyPoints="0;{key_points};1;1" keyTimes="0;{times};{OUT_AT / DUR:.4f};1"'
        f' calcMode="linear" dur="{DUR}s" repeatCount="indefinite"/>{shown(draw_from, OUT_AT, DUR, 0.2)}</circle>'
    )

    # The score, as it climbs
    rx = 790
    _eyebrow(svg, rx, y0 + 6, "SCORE", t)
    steps = [(0, SCORES[0]), (3, SCORES[3]), (5, SCORES[5]), (7, SCORES[7])]
    for k, (i, v) in enumerate(steps):
        a = at(px(i)) if k else 0.0
        b = at(px(steps[k + 1][0])) if k + 1 < len(steps) else OUT_AT
        color = t.good if k == len(steps) - 1 else t.fg
        svg.add(f'<g opacity="{1 if k == len(steps) - 1 else 0}">{shown(a, b, DUR, 0.12)}')
        svg.text(rx - 4, y0 + 78, str(v), "P", 72, color)
        svg.add("</g>")
    svg.text(rx, y0 + 104, "out of 100", "G", 14, t.muted)
    svg.add(f'<g>{shown(draw_to, OUT_AT, DUR)}')
    _pill(svg, rx, y0 + 124, f"+{SCORES[-1] - SCORES[0]} pts in 8 weeks", t.good, "#ffffff")
    svg.add("</g>")

    svg.text(
        (x0 + x1) / 2, h - 14, "Each fix ships, new runs come in, and Ratel reads them again.", "G", 14, t.muted, "middle"
    )
    return svg.render()


SCENES: dict[str, Callable[[Theme], str]] = {
    "find": scene_find,
    "fix": scene_fix,
    "improve": scene_improve,
}
