"""Fixes, the README's centerpiece: a run's spans, the pattern Ratel spots in them, the fix it
drafts, and the wall of the 16 kinds of fixes, each lighting up as it is found.

The kinds and their names are the product's (web/src/lib/views/fixes/kinds.ts); each example's
pattern is the signal that kind is drafted from (web/src/lib/synthesis/tool-crafter/kinds.ts and
the trace signals). The runs, tools and numbers are examples.
"""

from __future__ import annotations

from dataclasses import dataclass

from kit import Svg, Theme, glow, icon, measure, shown, tl, tl_move

KINDS = (
    "Rewrite a description", "Retire a tool", "Merge tools", "Combine steps",
    "Build a tool", "Add a skill", "Make a tool fail clearly", "Tighten a schema",
    "Fold a lookup in", "Run in parallel", "Return more in one call", "Pre-load context",
    "Split a tool", "Run a prerequisite first", "Tell two tools apart", "Return fewer results",
)


@dataclass(frozen=True)
class Span:
    label: str
    kind: str  # model, tool, error
    start: float  # seconds
    end: float
    hot: bool = False  # part of the pattern
    note: str = ""  # words after the bar
    to: float | None = None  # a new start it slides to (run in parallel)


@dataclass(frozen=True)
class Example:
    fix: str
    spans: tuple[Span, ...]
    pattern: str
    title: str
    evidence: str
    impact: str


M = "model call"
EXAMPLES = (
    Example(
        "Make a tool fail clearly",
        (Span(M, "model", 0, 0.9), Span("get_order", "error", 0.9, 2.6, True, "timeout"),
         Span("get_order", "error", 2.7, 4.4, True, "timeout"), Span("get_order", "error", 4.5, 6.2, True, "timeout"),
         Span(M, "model", 6.2, 7.3, note="“Sorry, I can't…”")),
        "The same call, the same error, three times. In 41 runs.",
        "get_order: say “no such order” instead of timing out, so the agent stops retrying",
        "Strong · 41 runs", "+4 pts",
    ),
    Example(
        "Tell two tools apart",
        (Span(M, "model", 0, 0.8), Span("search_orders", "tool", 0.8, 1.9, True, "0 results"),
         Span(M, "model", 1.9, 2.8, note="“Let me try another way”"), Span("find_order", "tool", 2.8, 3.9, True),
         Span(M, "model", 3.9, 5.0)),
        "Two tools picked for the same ask. In 18 runs.",
        "search_orders and find_order: say in each description when to use which",
        "Solid · 18 runs", "+2 pts",
    ),
    Example(
        "Retire a tool",
        (Span("get_order", "tool", 0, 7.4, note="1,204 calls"), Span("search_orders", "tool", 0, 5.3, note="862"),
         Span("refund_order", "tool", 0, 2.4, note="233"), Span("update_address", "tool", 0, 1.2, note="97"),
         Span("export_report", "error", 0, 0.08, True, "0 calls"), Span("bulk_import", "error", 0, 0.08, True, "0 calls")),
        "In every prompt, never called. 30 days.",
        "Retire export_report and bulk_import: nobody called them, and every prompt carries them",
        "Strong · 30 days", "−1.4k tokens",
    ),
    Example(
        "Combine steps",
        (Span(M, "model", 0, 0.7), Span("get_customer", "tool", 0.7, 1.5, True), Span(M, "model", 1.5, 2.3),
         Span("get_orders", "tool", 2.3, 3.2, True), Span(M, "model", 3.2, 4.0), Span("get_shipment", "tool", 4.0, 4.9, True)),
        "The same 3 calls in the same order. In 212 runs.",
        "One tool for get_customer → get_orders → get_shipment, called once",
        "Strong · 212 runs", "−2 calls",
    ),
    Example(
        "Run in parallel",
        (Span(M, "model", 0, 0.8), Span("check_stock", "tool", 0.8, 2.6, True),
         Span("check_price", "tool", 2.6, 4.3, True, to=0.8), Span(M, "model", 4.3, 5.4)),
        "Independent calls, made one after the other.",
        "check_stock and check_price don't depend on each other: call them together",
        "Solid · 27 runs", "−1.7 s",
    ),
    Example(
        "Build a tool",
        (Span(M, "model", 0, 0.7), Span("search_docs", "tool", 0.7, 1.6, True), Span("get_customer", "tool", 1.6, 2.4, True),
         Span("list_orders", "tool", 2.4, 3.5, True), Span("search_docs", "tool", 3.5, 4.4, True),
         Span(M, "model", 4.4, 5.6, note="“I can't send invoices”")),
        "“Send my invoice again”: a new detour every time. 37 asks.",
        "No tool sends an invoice copy: add send_invoice, and the detour goes away",
        "Strong · 37 asks", "+3 pts",
    ),
)

W, H = 960, 556
SLOT = 2.6
DUR = SLOT * len(EXAMPLES)


def _wrap(s: str, font: str, size: float, width: float) -> list[str]:
    lines, cur = [], ""
    for word in s.split(" "):
        test = f"{cur} {word}".strip()
        if measure(test, font, size) <= width or not cur:
            cur = test
        else:
            lines.append(cur)
            cur = word
    return [*lines, cur]


def fixes(t: Theme) -> str:
    svg = Svg(W, H, "Ratel spots patterns in your agent's spans and drafts the fix: 16 kinds, from retiring a "
                    "tool nobody calls to running independent calls in parallel")
    last = len(EXAMPLES) - 1

    # Frames: the run, the fix, the wall
    bx, by, bw, bh = 24, 44, 572, 276
    cx, cw = 620, 316
    svg.text(bx, 30, "A RUN OF YOUR AGENT", "MM", 12, t.muted, ls=1.4)
    svg.text(cx, 30, "THE FIX RATEL DRAFTS", "MM", 12, t.muted, ls=1.4)
    svg.add(glow(cx + cw / 2, by + bh / 2, cw * 0.5, bh * 0.55, t.accent, "fg", 0.14))
    svg.add(f'<rect x="{bx}" y="{by}" width="{bw}" height="{bh}" rx="14" fill="{t.card}" stroke="{t.border}"/>')
    svg.add(f'<rect x="{cx}" y="{by}" width="{cw}" height="{bh}" rx="14" fill="{t.card}" stroke="{t.border}"/>')
    lx, tx0, tx1 = bx + 18, bx + 170, bx + bw - 86
    for s in (0, 2, 4, 6):
        x = tx0 + s / 8 * (tx1 - tx0)
        svg.add(f'<path d="M{x:.1f} {by + 34}V{by + 222}" stroke="{t.border}" stroke-dasharray="2 4"/>')
        svg.text(x, by + 26, f"{s} s", "M", 11, t.muted, "middle")

    def sx(sec: float) -> float:
        return tx0 + sec / 8 * (tx1 - tx0)

    for i, ex in enumerate(EXAMPLES):
        s0 = i * SLOT
        base = "" if i == last else ' opacity="0"'
        svg.add(f"<g{base}>{shown(s0, s0 + SLOT - 0.25, DUR, 0.25)}")
        # The spans
        hot = [k for k, sp in enumerate(ex.spans) if sp.hot]
        for k, sp in enumerate(ex.spans):
            y = by + 46 + k * 30
            color = {"model": t.line, "tool": t.muted, "error": t.accent}[sp.kind]
            svg.text(lx, y + 13, sp.label, "M", 12, t.fg if sp.kind != "model" else t.muted)
            x0, x1 = sx(sp.start), max(sx(sp.end), sx(sp.start) + 3)
            move = ""
            if sp.to is not None:
                dx = sx(sp.to) - x0
                move = tl_move([(s0 + 1.3, (0, 0)), (s0 + 1.8, (dx, 0))], DUR)
            svg.add(f"<g>{move}")
            svg.add(f'<rect x="{x0:.1f}" y="{y + 2}" width="{x1 - x0:.1f}" height="14" rx="4" fill="{color}"/>')
            if sp.note:
                nc = t.accent_text if sp.kind == "error" else t.muted
                svg.text(x1 + 8, y + 13, sp.note, "G", 12, nc)
            svg.add("</g>")
        # The pattern, bracketed
        y0, y1 = by + 46 + hot[0] * 30 - 6, by + 46 + hot[-1] * 30 + 22
        svg.add(
            f'<g><rect x="{bx + 8}" y="{y0}" width="{bw - 16}" height="{y1 - y0}" rx="8" fill="{t.accent}" fill-opacity=".07"'
            f' stroke="{t.accent}" stroke-opacity=".7" stroke-dasharray="4 3"/>{shown(s0 + 0.7, s0 + SLOT, DUR, 0.2)}</g>'
        )
        svg.add(f"<g>{shown(s0 + 0.8, s0 + SLOT, DUR, 0.2)}")
        svg.add(icon("find", lx + 7, by + bh - 24, 15, t.accent_text))
        svg.text(lx + 22, by + bh - 19, ex.pattern, "GM", 13, t.accent_text)
        svg.add("</g>")

        # The fix
        svg.add(f"<g>{shown(s0 + 1.0, s0 + SLOT, DUR, 0.25)}<g>{tl_move([(s0 + 1.0, (0, 8)), (s0 + 1.4, (0, 0))], DUR)}")
        kw = measure(ex.fix, "MM", 12) + 22
        svg.add(f'<rect x="{cx + 18}" y="{by + 18}" width="{kw}" height="24" rx="12" fill="{t.accent}"/>')
        svg.text(cx + 29, by + 34, ex.fix, "MM", 12, t.on_accent)
        for j, line in enumerate(_wrap(ex.title, "GM", 16, cw - 40)[:4]):
            svg.text(cx + 18, by + 74 + j * 23, line, "GM", 16, t.fg)
        svg.text(cx + 18, by + 186, "EVIDENCE", "MM", 11, t.muted, ls=1.2)
        svg.text(cx + 18, by + 206, ex.evidence, "G", 14, t.fg)
        svg.text(cx + 176, by + 186, "IF FIXED", "MM", 11, t.muted, ls=1.2)
        svg.text(cx + 176, by + 208, ex.impact, "P", 20, t.accent_text)
        svg.add("</g></g>")
        svg.add("</g>")  # the example
    # The fix's button stays put
    svg.add(
        f'<rect x="{cx + 18}" y="{by + bh - 50}" width="{cw - 36}" height="34" rx="9" fill="none" stroke="{t.border}"/>'
    )
    svg.add(icon("copy", cx + 38, by + bh - 33, 15, t.fg))
    svg.text(cx + 54, by + bh - 28, "Copy prompt for your coding agent", "GM", 13, t.fg)

    # The wall of kinds
    wy = 352
    svg.text(24, wy, "16 KINDS OF FIXES, EACH FROM A PATTERN IN YOUR TRACES", "MM", 12, t.muted, ls=1.4)
    found = {ex.fix: i for i, ex in enumerate(EXAMPLES)}
    chip_w, chip_h, gap = 222, 32, 8
    for n, kind in enumerate(KINDS):
        r, c = divmod(n, 4)
        x, y = 24 + c * (chip_w + gap), wy + 14 + r * (chip_h + gap)
        svg.add(f'<rect x="{x}" y="{y}" width="{chip_w}" height="{chip_h}" rx="9" fill="{t.card}" stroke="{t.border}"/>')
        svg.add(f'<rect x="{x + 12}" y="{y + 13}" width="6" height="6" rx="1.5" fill="{t.line}"/>')
        if kind not in found:
            svg.text(x + 28, y + 21, kind, "G", 13, t.muted)
            continue
        at = found[kind] * SLOT + 1.0
        # Not found yet: the quiet label; found: the lit chip takes its place.
        svg.add(f'<g opacity="0">{tl("opacity", [(0, 1), (at, 1), (at + 0.2, 0), (DUR - 0.3, 0), (DUR, 1)], DUR)}')
        svg.text(x + 28, y + 21, kind, "G", 13, t.muted)
        svg.add("</g>")
        svg.add(f"<g>{tl('opacity', [(0, 0), (at, 0), (at + 0.25, 1), (DUR - 0.3, 1), (DUR, 0)], DUR)}")
        svg.add(
            f'<rect x="{x}" y="{y}" width="{chip_w}" height="{chip_h}" rx="9" fill="{t.accent}" fill-opacity=".1"'
            f' stroke="{t.accent}" stroke-opacity=".7"/>'
        )
        svg.add(f'<rect x="{x + 12}" y="{y + 13}" width="6" height="6" rx="1.5" fill="{t.accent}"/>')
        svg.text(x + 28, y + 21, kind, "GM", 13, t.accent_text)
        svg.add("</g>")
        svg.add(
            f'<rect x="{x - 3}" y="{y - 3}" width="{chip_w + 6}" height="{chip_h + 6}" rx="11" fill="none"'
            f' stroke="{t.accent}" opacity="0">{tl("opacity", [(at, 0), (at + 0.2, 0.8), (at + 1.2, 0)], DUR)}</rect>'
        )
    return svg.render()
