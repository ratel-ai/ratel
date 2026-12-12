"use client";

import { SegmentedControl } from "@ratel/design-system/tabs";
import { useEffect, useState } from "react";
import type { Theme } from "@/lib/console/theme/theme";

/**
 * Flips the page between light and dark for a side-by-side review. It sets the html attributes
 * for this visit only: the reader's saved choice (account menu) stays as it was.
 */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("dark");
  useEffect(() => {
    setTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark");
  }, []);
  return (
    <SegmentedControl
      label="Theme"
      value={theme}
      onValueChange={(next) => {
        const html = document.documentElement;
        html.dataset.themeChoice = next;
        html.dataset.theme = next;
        setTheme(next);
      }}
      options={[
        { value: "light", label: "Light" },
        { value: "dark", label: "Dark" },
      ]}
    />
  );
}
