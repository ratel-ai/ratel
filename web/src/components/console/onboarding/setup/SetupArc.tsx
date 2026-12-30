import "./setup-deck.css";
import type { NeedsYouSetup } from "@/lib/views/home/needs-you";

/** The arc, in px. */
const WIDTH = 104;
const HEIGHT = 30;
const REACH = { x: WIDTH / 2 - 8, y: 20 };
const FOOT = { x: WIDTH / 2, y: HEIGHT - 5 };
/** Half an ellipse, from the left end to the right one. */
const WAY = `M${FOOT.x - REACH.x} ${FOOT.y}A${REACH.x} ${REACH.y} 0 0 1 ${FOOT.x + REACH.x} ${FOOT.y}`;

const STEPS = 64;

/** The point after this share of the length of the arc: where the disc is with this `offset-distance`. */
function placeOf(share: number): { x: number; y: number } {
  const points = Array.from({ length: STEPS + 1 }, (_, step) => {
    const angle = Math.PI * (1 - step / STEPS);
    return { x: FOOT.x + Math.cos(angle) * REACH.x, y: FOOT.y - Math.sin(angle) * REACH.y };
  });
  const lengths = [0];
  for (const [step, { x, y }] of points.entries()) {
    const last = points[step - 1];
    if (last) lengths.push((lengths[step - 1] ?? 0) + Math.hypot(x - last.x, y - last.y));
  }
  const goal = share * (lengths[STEPS] ?? 0);
  const { x, y } = points[lengths.findIndex((length) => length >= goal - 1e-9)] ?? FOOT;
  // The same text on the server and in the browser.
  return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) };
}

/**
 * "Getting started" in the deck: a disc goes over an arc as the steps are done, as the moon goes over
 * a hill. After the first run it is the sun. A step that was put off has an open mark.
 */
export function SetupArc({
  progress,
  sunny,
  complete = false,
}: {
  progress: NonNullable<NeedsYouSetup["progress"]>;
  /** The project has its first run. */
  sunny: boolean;
  /** The last card is done, and still shows to say so. */
  complete?: boolean;
}) {
  const { total, states } = progress;
  const index = complete ? total : progress.index;
  const share = complete ? 1 : Math.max(0, index - 1) / total;
  return (
    <span className="setup-arc" data-sunny={sunny ? "" : undefined}>
      <svg aria-hidden="true" width={WIDTH} height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`}>
        <path className="way" d={WAY} />
        <path
          className="done"
          d={WAY}
          pathLength={1}
          strokeDasharray="1 2"
          strokeDashoffset={1 - share}
        />
        {Array.from({ length: total + 1 }, (_, at) => {
          const { x, y } = placeOf(at / total);
          return (
            <circle
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, in the plan's order.
              key={at}
              className="mark"
              data-state={at === 0 ? undefined : states[at - 1]}
              cx={x}
              cy={y}
              r={states[at - 1] === "skipped" ? 2 : 1.6}
            />
          );
        })}
        <g
          className="disc"
          style={{ offsetPath: `path("${WAY}")`, offsetDistance: `${share * 100}%` }}
        >
          <circle className="gap" r={9} />
          <path className="moon" d="M1.6 -5.6A5.8 5.8 0 1 0 5.6 1.6A4.7 4.7 0 0 1 1.6 -5.6Z" />
          <circle className="sun" r={5.6} />
        </g>
      </svg>
      <span>
        {index} of {total}
        {states.includes("skipped") ? (
          <span className="sr-only">
            , {states.filter((state) => state === "skipped").length} skipped
          </span>
        ) : null}
      </span>
    </span>
  );
}
