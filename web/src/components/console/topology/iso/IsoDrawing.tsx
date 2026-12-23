import { memo, type ReactNode } from "react";
import type { MapSystem, SystemsMap } from "@/lib/views/project-entities/iso/model";
import type { Block, PlacedLine, Places, Plate } from "@/lib/views/project-entities/iso/places";
import { BLOCK, PLATE } from "@/lib/views/project-entities/iso/sizes";
import { crosses, wayOf } from "@/lib/views/project-entities/iso/way";
import { KINDS } from "./iso-kinds";
import { shadowPicture } from "./shadow-picture";

/**
 * The drawing of the map in SVG: plates, lines and blocks with their icons. React draws the
 * elements one time for a layout; `paint-drawing.ts` writes their places and their light in each
 * frame. All that lies on the floor is in steps of the floor, and one matrix lays it down.
 */

/** Where two lines cross, the upper one has an edge of this width at both sides, in px. */
const EDGE = 2;
/** How soft the shadows are: at rest, and of a block that the pointer lifts. */
export const SHADE = {
  plate: { u: 13, v: 6, soft: 15 },
  system: { u: 5, v: 2, soft: 5, up: { u: 11, v: 6, soft: 10 } },
  last: { u: 7, v: 3, soft: 7, up: { u: 14, v: 8, soft: 13 } },
} as const;
/** The three points of a "+N more", in px. */
const MORE = { step: 10, radius: 1.8 } as const;

export const IsoDrawing = memo(function IsoDrawing({
  map,
  parts,
  id,
}: {
  map: SystemsMap;
  /** The places from the side: they decide what lies on what. */
  parts: readonly Places[];
  /** The start of the ids of its gradients. */
  id: string;
}) {
  return (
    <g data-camera="">
      {parts.map((places, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a part has no name but its place.
        <Part key={at} map={map} places={places} id={`${id}-${at}`} />
      ))}
    </g>
  );
});

function Part({ map, places, id }: { map: SystemsMap; places: Places; id: string }) {
  const { plates, blocks, lines } = places;
  const ways = lines.map(wayOf);
  const crossed = ways.some((way, at) => ways.slice(at + 1).some((other) => crosses(way, other)));
  // The thin lines lie on the wide ones.
  const stacked = crossed ? [...lines].sort((a, b) => b.width - a.width) : lines;
  // The blocks in front are drawn last. In both views, more u and more v is nearer to the camera.
  const byDepth = [...blocks].sort((a, b) => a.u + a.v - b.u - b.v);
  const groundOf = (system: string) => {
    const plate = plates.find((one) => one.id === map.system(system)?.plate);
    return plate ? groundClass(plate) : "iso-on-floor";
  };
  const ribbons = (pick: (line: PlacedLine) => { piece: string; ground: string }[]) =>
    stacked.flatMap((line) =>
      pick(line).map(({ piece, ground }) => (
        <g key={`${line.id} ${piece}`} data-line={line.id} data-piece={piece} className={ground}>
          {crossed ? <path className="iso-line-edge" strokeWidth={line.width + 2 * EDGE} /> : null}
          <path className="iso-line" strokeWidth={line.width} />
        </g>
      )),
    );
  return (
    <g data-part="">
      <g data-floor="" fill="none">
        {ribbons((line) => (line.drop ? [{ piece: "floor", ground: "iso-on-floor" }] : []))}
      </g>
      {plates.map((plate) => (
        <PlateShade key={plate.id} plate={plate} />
      ))}
      {plates.map((plate) => (
        <text key={plate.id} data-title={plate.id} className="iso-title">
          {plate.title}
        </text>
      ))}
      {plates.map((plate, at) => (
        <Slab
          key={plate.id}
          gradient={`${id}-plate-${at}`}
          data-plate={plate.clients ? "clients" : "systems"}
          data-id={plate.id}
          className="iso-on-floor"
        />
      ))}
      {stacked.flatMap((line) =>
        [line.drop && line.from, line.rise && line.to].map((end, at) =>
          end ? (
            <path
              key={`${line.id} ${at === 0 ? "drop" : "rise"}`}
              data-fall={line.id}
              data-end={at === 0 ? "drop" : "rise"}
              className={`iso-line-fall ${groundOf(end)}`}
            />
          ) : null,
        ),
      )}
      <g data-deck="" fill="none">
        {ribbons((line) => [
          { piece: "first", ground: groundOf(line.from) },
          ...(line.rise ? [{ piece: "second", ground: groundOf(line.to) }] : []),
        ])}
      </g>
      {byDepth.map((block) => (
        <BlockShade key={block.id} block={block} />
      ))}
      {byDepth.map((block) => {
        const system = map.system(block.id);
        return system ? (
          <Slab
            key={block.id}
            gradient={`${id}-block-${blocks.indexOf(block)}`}
            contour
            data-block=""
            data-id={block.id}
            data-look={system.unhealthy ? "" : undefined}
            className={groundOf(block.id)}
          >
            <Glyph system={system} />
          </Slab>
        ) : null;
      })}
    </g>
  );
}

/** A slab with a round corner: its side with a light and a dark face, and its top. */
function Slab({
  gradient,
  contour = false,
  className,
  children,
  ...data
}: {
  gradient: string;
  /** Under the side and the top: a white block has a back edge on a white plate. */
  contour?: boolean;
  className: string;
  children?: ReactNode;
  "data-id": string;
  "data-plate"?: string;
  "data-block"?: string;
  "data-look"?: string;
}) {
  return (
    <g {...data} className={`iso-slab ${className}`}>
      <linearGradient id={gradient} gradientUnits="userSpaceOnUse" y1={0} y2={0}>
        <stop className="iso-light" />
        <stop className="iso-dark" />
      </linearGradient>
      {contour ? (
        <>
          <path data-low="" className="iso-around" />
          <path data-high="" className="iso-around" />
        </>
      ) : null}
      <path data-side="" fill={`url(#${gradient})`} />
      <path data-top="" className="iso-top" />
      {children}
    </g>
  );
}

/** The icon on a block; three points on "+N more". */
function Glyph({ system }: { system: MapSystem }) {
  if (system.folded)
    return (
      <g data-glyph="more" className="iso-glyph" fill="currentColor">
        {[-1, 0, 1].map((step) => (
          <circle key={step} cx={step * MORE.step} r={MORE.radius} />
        ))}
      </g>
    );
  const Icon = KINDS[system.kind].icon;
  return (
    <g data-glyph="icon" className="iso-glyph">
      <Icon width={24} height={24} />
    </g>
  );
}

function PlateShade({ plate }: { plate: Plate }) {
  // In whole steps of 40: a plate that grows a little keeps its picture.
  const [w, d] = [plate.w, plate.d].map((size) => Math.ceil(size / 40) * 40) as [number, number];
  return (
    <g data-plate-shade={plate.id} data-w={w} data-d={d}>
      <Shade w={w} d={d} r={PLATE.corner} soft={SHADE.plate.soft} scale={0.5} />
    </g>
  );
}

function BlockShade({ block }: { block: Block }) {
  const { side } = block;
  const kind = SHADE[block.last ? "last" : "system"];
  return (
    <g data-block-shade={block.id}>
      {[kind.soft, kind.up.soft].map((soft) => (
        <Shade key={soft} w={side} d={side} r={side * BLOCK.corner} soft={soft} scale={2} />
      ))}
    </g>
  );
}

function Shade(props: { w: number; d: number; r: number; soft: number; scale: number }) {
  const picture = shadowPicture(props.w, props.d, props.r, props.soft, props.scale);
  const [width, height] = [picture?.width ?? 0, picture?.height ?? 0];
  return (
    <image
      className="iso-shade"
      href={picture?.href}
      x={-width / 2}
      y={-height / 2}
      width={width}
      height={height}
      preserveAspectRatio="none"
    />
  );
}

const groundClass = (plate: Plate): string => (plate.clients ? "iso-on-clients" : "iso-on-plate");
