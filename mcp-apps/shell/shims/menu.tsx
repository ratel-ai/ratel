import { cn } from "@ratel/design-system/cn";
import {
  type ButtonHTMLAttributes,
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

/**
 * @ratel/design-system's Menu inside a view (swapped in by scripts/build.mts): the parts a card's
 * short menu uses, without Base UI's menu and its positioning (~90 KB). It opens under its trigger;
 * the arrow keys move, Escape closes and gives the focus back, a press outside closes.
 */
type MenuState = {
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Closes, with the focus back on the trigger. */
  close: () => void;
};

const MenuContext = createContext<MenuState>({
  open: false,
  setOpen: () => {},
  close: () => {},
});
const ITEMS = '[role="menuitem"]:not(:disabled)';

export function Menu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>(ITEMS)?.focus();
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const close = () => {
    setOpen(false);
    root.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (!open) return;
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    if (event.key === "Escape") {
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const items = [...(root.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
      const at = items.indexOf(document.activeElement as HTMLElement);
      const step = event.key === "ArrowDown" ? 1 : -1;
      items[(at + step + items.length) % items.length]?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <MenuContext.Provider value={{ open, setOpen, close }}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the keys of the menu inside it. */}
      <span ref={root} className="relative inline-flex" onKeyDown={onKeyDown}>
        {children}
      </span>
    </MenuContext.Provider>
  );
}

export function MenuTrigger({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  const { open, setOpen } = useContext(MenuContext);
  return (
    <button
      type="button"
      {...props}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={() => setOpen(!open)}
    >
      {children}
    </button>
  );
}

export function MenuContent({ children }: { children: ReactNode; align?: string; side?: string }) {
  const { open } = useContext(MenuContext);
  if (!open) return null;
  return (
    <div
      role="menu"
      className="absolute top-full right-0 z-popover mt-1.5 min-w-48 rounded-xl border border-line bg-raised p-1 shadow-overlay"
    >
      {children}
    </div>
  );
}

export function MenuItem({
  icon,
  className,
  children,
  onClick,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & {
  icon?: ReactNode;
  onClick?: () => void;
}) {
  const { close } = useContext(MenuContext);
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      {...props}
      className={cn(
        "flex h-8 w-full cursor-default items-center gap-2 rounded-md px-2 text-left text-ui text-fg outline-none hover:bg-hover focus:bg-hover disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-fg-subtle",
        className,
      )}
      onClick={() => {
        close();
        onClick?.();
      }}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </button>
  );
}
