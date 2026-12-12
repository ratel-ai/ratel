"""Two of the README's concept animations, for GitHub's dark and light themes:

- Agent health: one score for the agent, the readings behind it, and the issues that pull it
  down, most points first (as web/src/lib/views/health shows them).
- Intents: what people ask, grouped into intents, the tools each one uses, what they ask next,
  and the intent no tool answers (as the intents map shows it).

The asks, tools and numbers are examples. Each element's own attributes give the finished
frame; SMIL animates from there.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from kit import Svg, Theme, glow, measure, shown, tl, tl_move

# ---------------------------------------------------------------------------------------------
# Agent health

READINGS = (
    ("Failing turns", "Runs end well", 91, "−6 pts"),
    ("Detours and corrections", "No self-corrections", 86, "−3 pts"),
    ("Wasted calls and time", "Calls work", 93, "−1 pt"),
)
ISSUES = (
    ("Retries after errors", "get_order · 8 runs", "+3 pts"),
    ("Gives up after a failure", "10 runs", "+3 pts"),
    ("Slow tool calls", "track_shipment · p95 9.2 s", "+1 pt"),
    ("A tool nobody calls", "export_report · 30 days", "+1 pt"),
)


def health(t: Theme) -> str:
    w, h, dur, out = 960, 420, 10.0, 9.3
    svg = Svg(w, h, "Agent health: a score of 82 out of 100, the readings behind it, and the issues that "
                    "pull it down, most points first")
    # The score
    svg.text(24, 30, "AGENT HEALTH · LAST 30 DAYS", "MM", 12, t.muted, ls=1.4)
    svg.add(f'<rect x="24" y="44" width="300" height="352" rx="14" fill="{t.card}" stroke="{t.border}"/>')
    svg.add(glow(174, 196, 130, 130, t.good, "hg", 0.12))
    cx, cy, r, n = 174, 196, 100, 44
    score = 82
    fill_from, fill_to = 0.3, 2.3
    for i in range(n):
        a = math.radians(135 + i * 270 / (n - 1))
        x, y = cx + r * math.cos(a), cy + r * math.sin(a)
        on = i < round(n * score / 100)
        lost = i in (n - 6, n - 4)
        color = t.accent if lost else (t.good if on else t.line)
        at = fill_from + i / n * (fill_to - fill_from)
        anim = tl("fill", [(at, t.line), (at + 0.1, color), (out, color), (dur, t.line)], dur) if on or lost else ""
        svg.add(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="4" fill="{color}">{anim}</circle>')
    steps = ((0.0, "0"), (0.8, "31"), (1.4, "58"), (1.9, "74"), (2.3, "82"))
    for k, (at, v) in enumerate(steps):
        end = steps[k + 1][0] if k + 1 < len(steps) else out
        svg.add(f'<g opacity="{1 if k == len(steps) - 1 else 0}">{shown(at, end, dur, 0.02)}')
        svg.text(cx, cy + 14, v, "P", 60, t.fg, "middle")
        svg.add("</g>")
    svg.text(cx, cy + 40, "of 100", "G", 13, t.muted, "middle")
    svg.add(f'<circle cx="{cx - 52}" cy="{cy + 112}" r="4" fill="{t.good}"/>')
    svg.text(cx - 42, cy + 117, "Good, with 4 issues", "GM", 14, t.fg)
    svg.text(cx, 380, "from 2,418 turns, read from OpenTelemetry", "G", 12, t.muted, "middle")

    # The readings
    rx, rw = 352, 584
    svg.text(rx, 30, "WHAT MAKES THE SCORE", "MM", 12, t.muted, ls=1.4)
    for k, (group, measure_name, rate, pts) in enumerate(READINGS):
        y = 44 + k * 46
        at = 0.6 + k * 0.3
        svg.add(f'<rect x="{rx}" y="{y}" width="{rw}" height="38" rx="10" fill="{t.card}" stroke="{t.border}"/>')
        svg.text(rx + 16, y + 24, group, "GM", 14, t.fg)
        svg.text(rx + 214, y + 24, measure_name, "G", 13, t.muted)
        for d in range(20):
            on = d < round(rate / 5)
            color = t.good if on else t.line
            anim = tl("fill", [(at + d * 0.04, t.line), (at + d * 0.04 + 0.05, color), (out, color), (dur, t.line)], dur)
            svg.add(f'<rect x="{rx + 346 + d * 6.5:.1f}" y="{y + 17}" width="4" height="4" rx="1" fill="{color}">{anim}</rect>')
        svg.text(rx + 514, y + 24, f"{rate}%", "MM", 13, t.fg, "end")
        svg.text(rx + rw - 14, y + 24, pts, "MM", 12, t.accent_text, "end")

    # The issues
    iy = 200
    svg.text(rx, iy - 10, "ISSUES, MOST POINTS FIRST", "MM", 12, t.muted, ls=1.4)
    for k, (title, meta, pts) in enumerate(ISSUES):
        y = iy + k * 50
        at = 2.6 + k * 0.4
        svg.add(f"<g>{shown(at, out, dur)}<g>{tl_move([(at, (12, 0)), (at + 0.4, (0, 0))], dur)}")
        svg.add(f'<rect x="{rx}" y="{y}" width="{rw}" height="42" rx="10" fill="{t.card}" stroke="{t.border}"/>')
        svg.add(f'<circle cx="{rx + 20}" cy="{y + 21}" r="4" fill="{t.accent if k < 2 else "#d4a72c"}"/>')
        svg.text(rx + 36, y + 26, title, "GM", 14, t.fg)
        svg.text(rx + 226, y + 26, meta, "M", 12, t.muted)
        pw = measure(f"{pts} if fixed", "MM", 12) + 20
        px = rx + rw - 12 - pw
        svg.add(f'<rect x="{px:.1f}" y="{y + 9}" width="{pw:.1f}" height="24" rx="12" fill="{t.accent}" fill-opacity=".12"/>')
        svg.text(px + 10, y + 25, f"{pts} if fixed", "MM", 12, t.accent_text)
        svg.add("</g></g>")
    return svg.render()


# ---------------------------------------------------------------------------------------------
# Intents

ASKS = (
    ("where is my order #4512?", "status"),
    ("I want a refund for the blue mug", "refunds"),
    ("can I get a copy of my invoice?", "invoices"),
    ("has it shipped yet?", "status"),
    ("deliver to my office instead", "address"),
    ("cancel order 4519", "cancel"),
    ("my refund still isn't here", "refunds"),
    ("send the invoice again please", "invoices"),
    ("track package 1Z999AA1", "status"),
    ("change my delivery address", "address"),
)


@dataclass(frozen=True)
class Intent:
    key: str
    name: str
    x: float
    y: float
    r: float
    share: str
    answered: str
    tools: tuple[str, ...]
    unanswered: bool = False


INTENTS = (
    Intent("status", "Order status", 520, 168, 92, "41% of asks", "96% answered", ("get_order", "track_shipment")),
    Intent("refunds", "Refunds", 736, 118, 64, "20% of asks", "88% answered", ("refund_order",)),
    Intent("address", "Address change", 688, 352, 60, "14% of asks", "93% answered", ("update_address",)),
    Intent("cancel", "Cancellations", 500, 378, 48, "9% of asks", "all answered", ("cancel_order",)),
    Intent("invoices", "Invoices", 872, 204, 54, "16% of asks", "mostly unanswered", (), True),
)
FLOWS = (("status", "refunds"), ("status", "address"))


def intents(t: Theme) -> str:
    w, h, dur, out = 960, 470, 12.0, 11.4
    svg = Svg(w, h, "Intents: what people ask your agent, grouped into intents with the tools each one uses; "
                    "invoices go mostly unanswered, because no tool answers them")
    by_key = {i.key: i for i in INTENTS}
    svg.text(24, 30, "WHAT PEOPLE ASK YOUR AGENT", "MM", 12, t.muted, ls=1.4)
    svg.text(340, 30, "INTENTS, AND THE TOOLS EACH ONE USES", "MM", 12, t.muted, ls=1.4)
    svg.add(
        f'<defs><marker id="ar" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">'
        f'<path d="M0 1L9 5L0 9" fill="none" stroke="{t.muted}" stroke-width="1.5"/></marker></defs>'
    )

    # When each ask lands, and how many each intent holds by then
    land = [0.5 + i * 0.75 for i in range(len(ASKS))]
    totals = {i.key: sum(1 for _, k in ASKS if k == i.key) for i in INTENTS}

    # Flows between intents, drawn once all the asks are in
    for a, b in FLOWS:
        p, q = by_key[a], by_key[b]
        ang = math.atan2(q.y - p.y, q.x - p.x)
        x0, y0 = p.x + p.r * math.cos(ang), p.y + p.r * math.sin(ang)
        x1, y1 = q.x - (q.r + 6) * math.cos(ang), q.y - (q.r + 6) * math.sin(ang)
        mx, my = (x0 + x1) / 2 - (y1 - y0) * 0.2, (y0 + y1) / 2 + (x1 - x0) * 0.2
        svg.add(
            f'<path d="M{x0:.1f} {y0:.1f}Q{mx:.1f} {my:.1f} {x1:.1f} {y1:.1f}" stroke="{t.muted}" stroke-width="1.3"'
            f' stroke-dasharray="3 4" marker-end="url(#ar)">{shown(land[-1] + 0.9, out, dur)}</path>'
        )
        svg.add(f"<g>{shown(land[-1] + 0.9, out, dur)}")
        svg.text(mx, my - 8, "then asks", "M", 11, t.muted, "middle")
        svg.add("</g>")

    # The intents
    for it in INTENTS:
        arrivals = [land[n] + 0.7 for n, (_, k) in enumerate(ASKS) if k == it.key]
        r0 = it.r * 0.42
        pts = [(0.0, r0)]
        for n, at in enumerate(arrivals, 1):
            pts += [(at, pts[-1][1]), (at + 0.25, r0 + (it.r - r0) * n / totals[it.key])]
        pts += [(out, it.r), (dur, r0)]
        stroke = t.accent if it.unanswered else t.border
        fill_op = ".1" if it.unanswered else "1"
        fill = t.accent if it.unanswered else t.card
        dash = ' stroke-dasharray="5 4"' if it.unanswered else ""
        svg.add(
            f'<circle cx="{it.x}" cy="{it.y}" r="{it.r}" fill="{fill}" fill-opacity="{fill_op}" stroke="{stroke}"{dash}>'
            f'{tl("r", pts, dur)}</circle>'
        )
        first = arrivals[0]
        name_c = t.accent_text if it.unanswered else t.fg
        svg.add(f"<g>{shown(first, out, dur)}")
        svg.text(it.x, it.y - 8, it.name, "GM", 14 if it.r > 55 else 13, name_c, "middle")
        svg.text(it.x, it.y + 9, it.share, "M", 11, t.muted, "middle")
        svg.add("</g>")
        svg.add(f"<g>{shown(arrivals[-1] + 0.3, out, dur)}")
        ok_c = t.accent_text if it.unanswered else t.good
        svg.text(it.x, it.y + 24, it.answered, "M", 11, ok_c, "middle")
        span = 104 if len(it.tools) > 1 else 0
        for j, tool in enumerate(it.tools):
            tx = it.x - span / 2 + j * span
            svg.add(f'<circle cx="{tx}" cy="{it.y + 46}" r="4" fill="{t.muted}"/>')
            svg.text(tx, it.y + 62, tool, "M", 10, t.muted, "middle")
        svg.add("</g>")

    # No tool answers invoices: that is a fix
    inv = by_key["invoices"]
    label = "No tool → Build a tool"
    lw = measure(label, "MM", 12) + 24
    lx = min(inv.x - lw / 2, w - 24 - lw)
    ly = inv.y + inv.r + 16
    svg.add(f"<g>{shown(land[-1] + 1.4, out, dur)}")
    svg.add(f'<rect x="{lx:.1f}" y="{ly}" width="{lw:.1f}" height="26" rx="13" fill="{t.accent}"/>')
    svg.text(lx + 12, ly + 17, label, "MM", 12, t.on_accent)
    svg.add("</g>")

    # The asks, one by one, each flying to its intent
    for n, ((ask, key), at) in enumerate(zip(ASKS, land, strict=True)):
        y = 46 + n * 40
        text = f"“{ask}”"
        pw = measure(text, "G", 13) + 24
        svg.add(f"<g>{shown(at, out, dur, 0.25)}<g>{tl_move([(at, (-10, 0)), (at + 0.3, (0, 0))], dur)}")
        svg.add(f'<rect x="24" y="{y}" width="{pw:.1f}" height="28" rx="14" fill="{t.card}" stroke="{t.border}"/>')
        svg.text(36, y + 18.5, text, "G", 13, t.fg)
        svg.add("</g></g>")
        it = by_key[key]
        sx, sy = 24 + pw + 4, y + 14
        path = f"M{sx:.1f} {sy}Q{(sx + it.x) / 2:.1f} {min(sy, it.y) - 40:.1f} {it.x} {it.y}"
        k0, k1 = at / dur, (at + 0.7) / dur
        dot_c = t.accent if it.unanswered else t.accent_text
        svg.add(
            f'<circle r="4" fill="{dot_c}" opacity="0"><animateMotion path="{path}" keyPoints="0;0;1;1"'
            f' keyTimes="0;{k0:.4f};{k1:.4f};1" calcMode="linear" dur="{dur}s" repeatCount="indefinite"/>'
            f'{tl("opacity", [(at, 0), (at + 0.05, 1), (at + 0.65, 1), (at + 0.7, 0)], dur)}</circle>'
        )
    return svg.render()
