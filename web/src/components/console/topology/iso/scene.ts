import type { Scene } from "@/lib/views/project-entities/iso/hit";

/** All that the painters need of one frame. */
export interface MapFrame extends Scene {
  /** 0 from the side, 1 from above. */
  flat: number;
  system(id: string): {
    /** From the share of what goes back to 1, for what is on the path of the focus. */
    lit: number;
    /** 1 under the pointer or with an open card. */
    lift: number;
    /** How clear it is, and how high above its place, in px: the entrance. */
    show: number;
    high: number;
  };
  line(id: string): { lit: number; strong: number; grown: number };
  plate(id: string): { show: number; sink: number };
}

/** What is not on the path goes back to this share of its colour. */
export const BACK = 0.4;
