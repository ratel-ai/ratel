"use client";

import { cn } from "@ratel/design-system/cn";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@ratel/design-system/menu";
import { BookOpen, Keyboard, Monitor, Moon, Sun } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { ConsoleAccount } from "@/lib/console/shell-data";
import { chooseTheme } from "@/lib/console/theme/choose-theme";
import { THEME_CHOICES, type ThemeChoice } from "@/lib/console/theme/theme";

const DOCS_URL = "https://docs.ratel.sh";

const THEME_ITEMS: Record<ThemeChoice, { label: string; icon: ReactNode }> = {
  system: { label: "System", icon: <Monitor /> },
  light: { label: "Light", icon: <Sun /> },
  dark: { label: "Dark", icon: <Moon /> },
};

/** The foot of the rail: who is signed in, the docs and the shortcuts. */
export function AccountMenu({
  account,
  collapsed,
  editionItems,
  editionEndItems,
  theme,
  onShortcuts,
}: {
  account: ConsoleAccount;
  collapsed: boolean;
  /** What the edition adds, such as profile and sign-out. */
  editionItems?: ReactNode;
  /** What the edition adds after the shortcuts, such as its tools and sign-out. */
  editionEndItems?: ReactNode;
  /** The reader's theme choice with `lightTheme` on; no Appearance item without it. */
  theme?: { choice: ThemeChoice } | null;
  onShortcuts: () => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        aria-label={`Account menu for ${account.name}`}
        className={cn(
          "flex h-9 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left outline-none transition-colors duration-120 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus data-popup-open:bg-hover",
          collapsed && "justify-center px-0",
        )}
      >
        <Avatar name={account.name} imageUrl={account.imageUrl} />
        {collapsed ? null : (
          <span className="min-w-0 flex-1 truncate text-ui text-fg-muted">{account.name}</span>
        )}
      </MenuTrigger>
      <MenuContent side="top" align="start" className="w-60">
        <div className="px-2 pt-1.5 pb-2">
          <p className="truncate text-ui font-medium text-fg">{account.name}</p>
          {account.email ? (
            <p className="truncate text-xs text-fg-subtle">{account.email}</p>
          ) : null}
          {account.note ? <p className="mt-1 text-xs text-warning">{account.note}</p> : null}
        </div>
        <MenuSeparator />
        {editionItems}
        <MenuItem
          icon={<BookOpen />}
          onClick={() => window.open(DOCS_URL, "_blank", "noopener,noreferrer")}
        >
          Documentation
        </MenuItem>
        <MenuItem icon={<Keyboard />} shortcut="?" onClick={onShortcuts}>
          Keyboard shortcuts
        </MenuItem>
        {theme ? <MenuSeparator /> : null}
        {theme ? <Appearance initial={theme.choice} /> : null}
        {editionEndItems}
      </MenuContent>
    </Menu>
  );
}

/** System, Light or Dark: the page follows a pick at once, and the cookie keeps it. */
export function Appearance({ initial }: { initial: ThemeChoice }) {
  const [choice, setChoice] = useState(initial);
  return (
    <MenuGroup label="Appearance">
      <MenuRadioGroup
        value={choice}
        onValueChange={(value: ThemeChoice) => {
          setChoice(value);
          chooseTheme(value);
        }}
      >
        {THEME_CHOICES.map((value) => (
          <MenuRadioItem
            key={value}
            value={value}
            icon={THEME_ITEMS[value].icon}
            closeOnClick={false}
          >
            {THEME_ITEMS[value].label}
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
    </MenuGroup>
  );
}

/** The profile photo when the session has one, else the initials (upstream's AccountMenu). */
export function Avatar({ name, imageUrl }: { name: string; imageUrl: string | null }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
  if (imageUrl) {
    // A 24px avatar from the identity provider's CDN; next/image buys nothing here.
    // biome-ignore lint/performance/noImgElement: as upstream, a plain img
    return <img src={imageUrl} alt="" className="size-6 shrink-0 rounded-full" />;
  }
  return (
    <span
      aria-hidden
      className="flex size-6 shrink-0 items-center justify-center rounded-full border border-line bg-selected text-xs font-medium text-fg-muted"
    >
      {initials || "?"}
    </span>
  );
}
