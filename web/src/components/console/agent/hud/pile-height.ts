import { type RefObject, useLayoutEffect, useRef } from "react";

/** How long the pile takes from one height to another, in ms. */
const GROW_MS = 340;
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
/** What gives a card its height: its words with their evidence, and its actions. */
const CONTENT = ".hud-card-words, .hud-card-actions";

/**
 * In the deck the pile goes from one height to the other when its front card opens, closes, or gives
 * its place to a taller one (`key`), and when the evidence of a card comes a moment later. It stands
 * on its lower edge, so the actions keep their place.
 */
export function usePileHeight(pile: RefObject<HTMLElement | null>, isOn: boolean, key: string) {
  const followed = useRef<ReturnType<typeof followHeight> | null>(null);
  const last = useRef(key);
  useLayoutEffect(() => {
    if (!isOn || !pile.current) return;
    const follow = followHeight(pile.current);
    followed.current = follow;
    return () => {
      follow.stop();
      followed.current = null;
    };
  }, [pile, isOn]);
  // Each render can bring a card or its evidence. Only a new key is a movement of its own.
  useLayoutEffect(() => {
    followed.current?.watch();
    if (last.current !== key) followed.current?.move();
    last.current = key;
  });
}

function followHeight(node: HTMLElement) {
  /** Where the pile stands, or goes to. */
  let height = node.offsetHeight;
  let width = node.offsetWidth;
  let motion: Animation | null = null;

  const end = () => {
    motion = null;
    delete node.dataset.sizing;
  };

  /** Goes to the height that the cards have now. A movement to that height goes on as it was. */
  const move = () => {
    const running = motion;
    const from = running ? node.offsetHeight : height;
    const time = running?.currentTime ?? 0;
    // Without the movement the pile has its own height. Nothing paints before it is back.
    running?.cancel();
    const target = node.offsetHeight;
    if (running && Math.abs(target - height) < 1) {
      running.play();
      running.currentTime = time;
      return;
    }
    height = target;
    width = node.offsetWidth;
    if (running) end();
    if (Math.abs(from - target) < 1) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    node.dataset.sizing = "";
    motion = node.animate([{ height: `${from}px` }, { height: `${target}px` }], {
      duration: GROW_MS,
      easing: EASE,
    });
    motion.onfinish = end;
  };

  /** In a window of another size the pile is there at once. */
  const jump = () => {
    motion?.cancel();
    end();
    height = node.offsetHeight;
    width = node.offsetWidth;
  };
  window.addEventListener("resize", jump);
  const observer = new ResizeObserver(() => (node.offsetWidth === width ? move() : jump()));
  const watched = new Set<Element>();

  return {
    move,
    /** Follows the cards that are in the pile now. */
    watch() {
      const now = new Set(node.querySelectorAll(CONTENT));
      for (const part of watched) {
        if (now.has(part)) continue;
        observer.unobserve(part);
        watched.delete(part);
      }
      for (const part of now) {
        if (watched.has(part)) continue;
        observer.observe(part);
        watched.add(part);
      }
    },
    stop() {
      window.removeEventListener("resize", jump);
      observer.disconnect();
      motion?.cancel();
      end();
    },
  };
}
