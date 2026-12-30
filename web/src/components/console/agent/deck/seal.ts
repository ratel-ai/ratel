import { BADGER_PATH } from "@ratel/design-system/badger-mark";
import { PAPERS, type Paper } from "@ratel/design-system/paper";
import type { Size } from "@/lib/views/home/deck/places";

/**
 * The seal of a decision: a disc of the accent ink with a wavy edge, a braid as on a banknote, the
 * mark, one word and the day. It is drawn one time. The ink is worn, because a stamp never prints in
 * full. It is decoration: the header line says the same in words.
 */

/** Where the seal falls on a card, as shares of it. */
export const SEAL_AT = { x: 0.675, y: 0.435 };

const SIZE = 184;
/** The seal starts large in the air, so it needs more pixels than the screen has. */
const DENSITY = 3;
const TAU = Math.PI * 2;
const TEETH = 44;
/** The widest word that fits in the inner ring, in px. */
const WORD_ROOM = 104;
/** Its turn in degrees, the time in ms, and its size in the air. */
const FALL = { turn: -11, ms: 165, high: 1.5 };

export function drawSeal(word: string, paper: Paper, day: Date): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.className = "deck-seal";
  canvas.ariaHidden = "true";
  canvas.width = SIZE * DENSITY;
  canvas.height = SIZE * DENSITY;
  const pen = canvas.getContext("2d");
  if (!pen) return canvas;
  const inks = PAPERS[paper];
  const family = getComputedStyle(document.body).fontFamily;
  pen.scale(DENSITY, DENSITY);
  pen.translate(SIZE / 2, SIZE / 2);
  pen.fillStyle = inks.accent;
  disc(pen);
  const dark = inks.scheme === "dark" ? inks.buttonText : inks.text;
  pen.strokeStyle = dark;
  pen.fillStyle = dark;
  ring(pen, 83.5);
  braid(pen);
  ring(pen, 62.5);
  badger(pen);
  letters(pen, word, day, family);
  wear(pen, word);
  return canvas;
}

/** The seal falls on the card, faster and faster, as a hand brings a stamp down. */
export async function dropSeal(
  seal: HTMLElement,
  { on, slot, still }: { on: HTMLElement; slot: Size; still: boolean },
): Promise<void> {
  const size = slot.w / 408;
  const place = (grown: number) =>
    `translate(${slot.w * SEAL_AT.x - SIZE / 2}px, ${slot.h * SEAL_AT.y - SIZE / 2}px) translateZ(2px) rotate(${FALL.turn}deg) scale(${grown * size})`;
  seal.style.transform = place(1);
  on.append(seal);
  if (still) return;
  const steps = [0, 0.25, 0.5, 0.75, 1];
  const fall = seal.animate(
    steps.map((share) => ({
      transform: place(1 + FALL.high * (1 - share * share)),
      opacity: Math.min(1, share * 2.4),
    })),
    { duration: FALL.ms },
  );
  await fall.finished.catch(() => undefined);
}

function disc(pen: CanvasRenderingContext2D): void {
  pen.beginPath();
  for (let step = 0; step <= 900; step += 1) {
    const angle = (step / 900) * TAU;
    const reach = 89 + 2.4 * Math.cos(angle * TEETH);
    pen.lineTo(Math.cos(angle) * reach, Math.sin(angle) * reach);
  }
  pen.closePath();
  pen.fill();
}

function ring(pen: CanvasRenderingContext2D, reach: number): void {
  pen.lineWidth = 1.1;
  pen.beginPath();
  pen.arc(0, 0, reach, 0, TAU);
  pen.stroke();
}

/** Three waves that cross each other around the seal. */
function braid(pen: CanvasRenderingContext2D): void {
  pen.lineWidth = 1.05;
  for (let wave = 0; wave < 3; wave += 1) {
    pen.beginPath();
    for (let step = 0; step <= 720; step += 1) {
      const angle = (step / 720) * TAU;
      const at = 73 + 7.4 * Math.sin(angle * 26 + (wave * TAU) / 3);
      pen.lineTo(Math.cos(angle) * at, Math.sin(angle) * at);
    }
    pen.closePath();
    pen.stroke();
  }
}

function badger(pen: CanvasRenderingContext2D): void {
  const width = 44;
  pen.save();
  pen.translate(-width / 2, -41);
  pen.scale(width / 552, width / 552);
  pen.fill(new Path2D(BADGER_PATH), "evenodd");
  pen.restore();
}

function letters(pen: CanvasRenderingContext2D, word: string, day: Date, family: string): void {
  pen.textAlign = "center";
  pen.letterSpacing = "-0.9px";
  pen.font = `680 30px ${family}`;
  const size = Math.min(30, (30 * WORD_ROOM) / pen.measureText(word).width);
  pen.font = `680 ${size}px ${family}`;
  pen.fillText(word, 0, 8 + size * 0.16);
  pen.letterSpacing = "-0.1px";
  pen.font = `600 12px ${family}`;
  pen.fillText(day.toLocaleDateString("en", { day: "numeric", month: "short" }), 0, 36);
}

/** Small places without ink. The same word always has the same ones. */
function wear(pen: CanvasRenderingContext2D, word: string): void {
  let seed = [...word].reduce((sum, letter) => sum * 31 + letter.charCodeAt(0), 7) >>> 0;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  pen.save();
  pen.globalCompositeOperation = "destination-out";
  for (let index = 0; index < 900; index += 1) {
    const angle = random() * TAU;
    const reach = 92 * Math.sqrt(random());
    pen.globalAlpha = 0.2 + random() * 0.6;
    pen.beginPath();
    pen.arc(
      Math.cos(angle) * reach,
      Math.sin(angle) * reach,
      0.2 + random() ** 6 * 1.4,
      0,
      TAU,
    );
    pen.fill();
  }
  pen.restore();
}
