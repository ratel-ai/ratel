/** The lines of the ground, and the points of each one. */
const LINES = 15;
const POINTS = 80;
const WIDTH = 800;
const HEIGHT = 72;

/**
 * The ground that Ratel listens to for the first run: flat lines with one small rise. It never moves:
 * the words under it say that it listens.
 */
export function ListeningGround() {
  return (
    <svg
      aria-hidden="true"
      className="setup-ground"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none"
    >
      {GROUND.map((d) => (
        <path key={d} d={d} vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}

const GROUND = Array.from({ length: LINES }, (_, line) => {
  const deep = line / (LINES - 1);
  return Array.from({ length: POINTS + 1 }, (_, point) => {
    const x = point / POINTS;
    const away = (x - 0.4) / 0.075;
    const rise = Math.exp(-away * away) * Math.cos(away * 2.6) * (1 - deep) ** 1.6 * 11;
    const y = 14 + deep * (HEIGHT - 20) - rise + Math.sin(x * 21 + line * 1.9) * 0.7;
    return `${point ? "L" : "M"}${(x * WIDTH).toFixed(1)} ${y.toFixed(2)}`;
  }).join("");
});
