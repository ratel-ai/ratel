// Renders the rail icon scenes (src/components/console/shell/motion/) frame by frame, for
// review: a strip of frames and a GIF. Dev tool; needs agent-browser and ffmpeg on the PATH.
//   pnpm exec tsx scripts/nav-icon-preview.mts --out <dir> [--icons overview,health] [--ms 2400] [--step 40]
// Each frame pauses every animation at one time, so the strip shows the exact cycle: its first
// and last frames must match (the loop's seam).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NAV_ICONS } from "../src/components/console/shell/nav-icons";
import type { NavIconName } from "../src/lib/console/navigation";

const RAIL: [NavIconName, string][] = [
  ["overview", "Overview"],
  ["improvements", "Improvements"],
  ["health", "Agent Health"],
  ["traces", "Traces"],
  ["projects", "Systems"],
  ["intents", "Intents"],
  ["self-corrections", "Insights"],
  ["dashboards", "Dashboards"],
  ["alerts", "Monitoring"],
  ["catalog", "Context"],
  ["agent", "Agent"],
  ["settings", "Settings"],
];

function arg(name: string, fallback?: string): string {
  const at = process.argv.indexOf(`--${name}`);
  const value = at >= 0 ? process.argv[at + 1] : fallback;
  if (value === undefined) throw new Error(`missing --${name}`);
  return value;
}

/** The motion CSS with its @imports inlined, as the app's build does. */
function motionCss(): string {
  const entry = resolve("src/components/console/shell/nav-icon-motion.css");
  return readFileSync(entry, "utf8").replace(/@import "([^"]+)";/g, (_, path: string) =>
    readFileSync(join(dirname(entry), path), "utf8"),
  );
}

const out = resolve(arg("out"));
const only = arg("icons", RAIL.map(([key]) => key).join(",")).split(",");
const total = Number(arg("ms", "2400"));
const step = Number(arg("step", "40"));
const rows = RAIL.filter(([key]) => only.includes(key));

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "frames"), { recursive: true });
const body = rows
  .map(
    ([key, label]) =>
      `<a data-nav-motion="on">${renderToStaticMarkup(
        createElement(NAV_ICONS[key], {
          "data-nav-icon": key,
          strokeWidth: 1.5,
          width: 16,
          height: 16,
          "aria-hidden": true,
        }),
      )}<span>${label}</span></a>`,
  )
  .join("");
const page = join(out, "preview.html");
writeFileSync(
  page,
  `<html><style>body{background:#0a0a0a;color:#c8c8c8;font:14px system-ui;margin:10px;zoom:4}a{display:flex;gap:10px;align-items:center;height:30px;padding:0 8px}svg{color:#e6e6e6}</style><style>${motionCss()}</style><body>${body}</body></html>`,
);

const session = `nav-icon-preview-${process.pid}`;
const browser = (...args: string[]) =>
  execFileSync("agent-browser", ["--session", session, ...args], { stdio: "pipe" });
try {
  browser("open", `file://${page}`);
  browser("set", "viewport", "640", String(40 + rows.length * 120));
  const frames = Math.floor(total / step) + 1;
  for (let i = 0; i < frames; i++) {
    browser(
      "eval",
      `document.getAnimations().forEach(a=>{a.pause();a.currentTime=${i * step}});1`,
    );
    browser("screenshot", join(out, "frames", `f${String(i).padStart(3, "0")}.png`));
  }
} finally {
  browser("close");
}

const frames = join(out, "frames", "f%03d.png");
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
// Icons only, every second frame, in rows of 16.
const stripRows = Math.ceil((Math.floor(total / step) + 1) / 2 / 16);
ffmpeg(
  "-start_number",
  "0",
  "-i",
  frames,
  "-vf",
  `select='not(mod(n\\,2))',crop=120:ih:40:0,tile=16x${stripRows}`,
  "-frames:v",
  "1",
  join(out, "strip.png"),
);
ffmpeg(
  "-framerate",
  String(Math.round(1000 / step)),
  "-start_number",
  "0",
  "-i",
  frames,
  "-vf",
  "crop=480:ih:0:0,scale=240:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse=dither=none",
  join(out, "preview.gif"),
);
console.log(`frames, strip.png and preview.gif in ${out}`);
