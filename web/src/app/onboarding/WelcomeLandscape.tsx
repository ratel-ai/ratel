import "./welcome.css";
import { BadgerMark } from "@ratel/design-system/badger-mark";
import { paperStyle } from "@ratel/design-system/paper";
import type { ReactNode } from "react";

/**
 * `/onboarding` with the look `deck`: the night fills the window, and the words of the step stand on
 * the calm part of its sky. The browser takes one of the two pictures, for a wide window or a phone.
 */
export function WelcomeLandscape({
  children,
  action,
  wide = false,
}: {
  children: ReactNode;
  /** At the right of the first line. */
  action?: ReactNode;
  /** A step that is a card with its evidence, and not the words alone. */
  wide?: boolean;
}) {
  return (
    <main
      className="welcome"
      data-paper="evergreen"
      data-wide={wide ? "" : undefined}
      style={paperStyle("evergreen")}
    >
      <picture className="welcome-land">
        <source
          media="(max-width: 767px)"
          srcSet="/landscapes/welcome-phone.avif"
          type="image/avif"
        />
        <source
          media="(max-width: 767px)"
          srcSet="/landscapes/welcome-phone.webp"
          type="image/webp"
        />
        <source srcSet="/landscapes/welcome.avif" type="image/avif" />
        <img
          src="/landscapes/welcome.webp"
          alt=""
          fetchPriority="high"
          decoding="async"
          draggable={false}
        />
      </picture>
      <p className="welcome-brand welcome-calm">
        <BadgerMark className="h-4 w-auto" />
        Ratel
      </p>
      {action}
      {children}
      <p className="welcome-caption welcome-calm">
        Ratel, also called honey badger. Digs for a living.
      </p>
    </main>
  );
}
