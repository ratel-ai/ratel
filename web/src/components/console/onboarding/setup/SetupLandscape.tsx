"use client";

import type { DeckCardRoom } from "@ratel/design-system/deck-card";
import { type CSSProperties, useEffect, useState } from "react";
import { preload } from "react-dom";
import { landSize, landscapeOf } from "@/lib/console/onboarding/landscape";
import type { OnboardingPose } from "@/lib/contracts/onboarding-plan";
import type { SetupCardView } from "./SetupCardFrame";

/**
 * The engraved landscape of a setup card. Its foot is where the words start, so a card with more
 * words has less sky. When night turns to day the new picture comes over the last one, which goes
 * once it is covered.
 */
export function SetupLandscape({
  pose,
  mood,
  room: { width, height, top, bottom: foot },
}: {
  pose: OnboardingPose | null;
  mood: SetupCardView["mood"];
  /** What the words of the card leave to the picture. */
  room: DeckCardRoom;
}) {
  const name = landscapeOf(pose, mood);
  const [names, setNames] = useState([name]);
  if (names.at(-1) !== name) setNames([...names.filter((other) => other !== name), name]);
  /** The last picture that came. The one before it stays until then. */
  const [came, setCame] = useState<string | null>(null);
  const size = landSize(width, height - top - foot);
  return (
    <div
      className="setup-landscape"
      data-small={size < 1 ? "" : undefined}
      style={{ "--land": size } as CSSProperties}
    >
      {names.map((shown) => (
        <Picture
          key={shown}
          name={shown}
          foot={foot}
          leaving={shown !== name && came === name}
          onHere={setCame}
          onGone={() => setNames((now) => now.filter((other) => other !== shown))}
        />
      ))}
    </div>
  );
}

/** Asks for the picture with the page: the card draws it once its words have their size. */
export function usePreloadedLandscape(name: string | null): void {
  if (!name) return;
  preload(`/landscapes/${name}.avif`, { as: "image", type: "image/avif", fetchPriority: "high" });
}

/** The pictures of the cards to come. The page holds them, so a card draws its own at once. */
const ahead = new Map<string, HTMLImageElement>();

/** Gets the pictures of the next card, when the browser has time. */
export function useNextLandscapes(names: readonly string[]): void {
  const list = names.join();
  useEffect(() => {
    if (!list) return;
    const get = () => {
      for (const name of list.split(",")) {
        if (ahead.has(name)) continue;
        const image = new Image();
        image.src = `/landscapes/${name}.avif`;
        ahead.set(name, image);
      }
    };
    // Safari has no idle callback.
    if (!window.requestIdleCallback) {
      const later = window.setTimeout(get, 2_000);
      return () => window.clearTimeout(later);
    }
    const idle = window.requestIdleCallback(get, { timeout: 5_000 });
    return () => window.cancelIdleCallback(idle);
  }, [list]);
}

function Picture({
  name,
  foot,
  leaving,
  onHere,
  onGone,
}: {
  name: string;
  foot: number;
  leaving: boolean;
  onHere: (name: string) => void;
  onGone: () => void;
}) {
  const [here, setHere] = useState(false);
  const come = () => {
    if (here) return;
    setHere(true);
    onHere(name);
  };
  return (
    <picture>
      <source srcSet={`/landscapes/${name}.avif`} type="image/avif" />
      <img
        ref={(image) => {
          if (image?.complete) come();
        }}
        src={`/landscapes/${name}.webp`}
        alt=""
        width={408}
        height={400}
        decoding="async"
        draggable={false}
        style={{ bottom: foot }}
        data-here={here && !leaving ? "" : undefined}
        onLoad={come}
        onTransitionEnd={leaving ? onGone : undefined}
      />
    </picture>
  );
}
