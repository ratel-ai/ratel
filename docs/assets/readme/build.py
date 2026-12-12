"""Draws the README's images: the hero, the loop, the three scenes and the link buttons, each for
GitHub's dark and light themes. The fonts (Geist, Geist Mono, Geist Pixel Square) are subset to the glyphs each
image uses and embedded, so an image looks the same everywhere GitHub shows it.

Run from the repository root, after `pnpm install` (the fonts come from the `geist` package):

    uv run --with fonttools --with brotli docs/assets/readme/build.py
"""

from __future__ import annotations

import math
import random
from dataclasses import dataclass

from kit import BADGER, BRANDS, DARK, LIGHT, OUT, Svg, Theme, badger, icon, measure
from scenes import SCENES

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
        ' stroke-dashoffset="0" stroke-linecap="round">'
        f'<animate attributeName="stroke-dashoffset" values="{length:.0f};{length - to_ship:.0f};0;0" keyTimes="{times}"'
        f' dur="{dur}s" repeatCount="indefinite"/>'
        f'<animate attributeName="opacity" values="1;1;0" keyTimes="0;0.93;1" dur="{dur}s" repeatCount="indefinite"/>'
        "</path>"
    )
    svg.add(
        f'<circle r="5" fill="{t.accent}" opacity="0"><animateMotion path="{p.svg()}" keyPoints="0;{kp:.4f};1;1" keyTimes="{times}"'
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
            f'<g><animate attributeName="opacity" values="0;0;1;1;0" keyTimes="{show}" dur="{dur}s"'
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
        for name, draw in SCENES.items():
            (OUT / f"scene-{name}-{theme.name}.svg").write_text(draw(theme))
    for b in BUTTONS:
        (OUT / f"{b.file}.svg").write_text(button(b))
    for f in sorted(OUT.glob("*.svg")):
        print(f"{f.name:28} {f.stat().st_size / 1024:6.1f} KB")


if __name__ == "__main__":
    main()
