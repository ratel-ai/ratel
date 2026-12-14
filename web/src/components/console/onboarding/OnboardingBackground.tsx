import type { OnboardingBackdropProps } from "@/lib/contracts/composition";

/** The side of one tile: five pixels by five, like the brand's pictograms. */
const TILE = 40;
const PITCH = TILE / 5;
const PIXEL = 6;
/** How many of a tile's 25 pixels are lit in each band, from the top of the ground down. */
const BANDS = [1, 2, 3, 5, 7, 9, 12, 15] as const;

/** The order a tile's pixels light in: each step lands far from the one before, so a band is even. */
function pixels(count: number): Array<{ x: number; y: number }> {
  return Array.from({ length: 25 }, (_, index) => ({
    x: index % 5,
    y: Math.floor(index / 5),
  })).filter(({ x, y }) => 5 * ((x + 2 * y) % 5) + ((2 * x + y) % 5) < count);
}

/** The pixel ground stays still. The light above it follows onboarding progress. */
export function OnboardingBackground({ level = 0 }: OnboardingBackdropProps = {}) {
  return (
    <div aria-hidden className="fixed inset-0 z-0 overflow-hidden bg-app">
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(60% 50% at 50% -10%, color-mix(in oklab, var(--ds-fg) 5%, transparent), transparent 70%)",
        }}
      />
      {/* The flow's progress: a wider light that fills in as steps are done. */}
      <div
        className="absolute inset-0 transition-opacity duration-1000 ease-out motion-reduce:transition-none"
        style={{
          opacity: Math.max(0, Math.min(1, level)),
          background:
            "radial-gradient(80% 70% at 50% -10%, color-mix(in oklab, var(--ds-fg) 6%, transparent), transparent 75%)",
        }}
      />
      <svg
        aria-hidden="true"
        className="absolute inset-x-0 bottom-0 w-full text-success-subtle"
        height={BANDS.length * TILE}
      >
        {BANDS.map((count, band) => (
          <g key={count}>
            <pattern
              id={`ground-${band}`}
              width={TILE}
              height={TILE}
              y={band * TILE}
              patternUnits="userSpaceOnUse"
            >
              {pixels(count).map(({ x, y }) => (
                <rect
                  key={`${x}-${y}`}
                  x={x * PITCH}
                  y={y * PITCH}
                  width={PIXEL}
                  height={PIXEL}
                  fill="currentColor"
                />
              ))}
            </pattern>
            <rect y={band * TILE} width="100%" height={TILE} fill={`url(#ground-${band})`} />
          </g>
        ))}
      </svg>
    </div>
  );
}
