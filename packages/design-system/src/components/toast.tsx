"use client";

import { Toast } from "@base-ui/react/toast";
import { CheckCircle2, CircleAlert, Info, X } from "lucide-react";
import { createContext, type ReactNode, useContext } from "react";
import { buttonVariants } from "./button-variants";

/**
 * One toast stack for the whole app. The manager is module-level so any client
 * code can call `toast()`; `<Toaster />` is mounted once by the shell.
 */
const manager = Toast.createToastManager();

export type ToastTone = "neutral" | "success" | "danger";

/** Who the toast speaks for: an agent's toast grows out of the agent where it is docked. */
export type ToastSource = "agent";

export type ToastOptions = {
  title: string;
  description?: string;
  tone?: ToastTone;
  /** Undo for reversible changes (DESIGN.md, Destructive actions). */
  action?: { label: string; onClick: () => void };
  /** Milliseconds; 0 keeps it until dismissed. Toasts with an action stay 8 s. */
  timeout?: number;
  /**
   * The toast closed: its time ended, the person closed it, or its action ran (then after the
   * action). A change that waits for Undo is sent from here.
   */
  onClose?: () => void;
  /** An agent's toast: docked, it grows out of the agent's top edge instead of fading in. */
  source?: ToastSource;
};

export function toast({
  title,
  description,
  tone = "neutral",
  action,
  timeout,
  onClose,
  source,
}: ToastOptions): string {
  const id: string = manager.add({
    title,
    description,
    type: tone,
    data: source ? { source } : undefined,
    timeout: timeout ?? (action ? 8000 : 5000),
    onClose,
    actionProps: action
      ? {
          children: action.label,
          // The action runs once: the toast closes as it fires, so Undo can't be sent twice. It
          // runs before the close, so `onClose` sees what it undid.
          // An action that throws still closes its toast.
          onClick: () => {
            try {
              action.onClick();
            } finally {
              manager.close(id);
            }
          },
        }
      : undefined,
  });
  return id;
}

/** Close a toast before its time: what its action would undo is past undoing. */
export function closeToast(id: string): void {
  manager.close(id);
}

/** Close every toast: the reader went on to what they cover. An Undo closed this way is not run. */
export function closeAllToasts(): void {
  manager.close();
}

// Inside `ToastProvider`: the toaster uses it and has none of its own.
const Provided = createContext(false);

/**
 * The toasts' state, for an app that reads it out of the toaster (`useToastCount`). Mount the
 * `Toaster` inside it. Without it, the `Toaster` carries its own.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  return (
    <Toast.Provider toastManager={manager}>
      <Provided.Provider value={true}>{children}</Provided.Provider>
    </Toast.Provider>
  );
}

/** How many toasts show now (not on their way out, not past the limit). Inside `ToastProvider`. */
export function useToastCount(): number {
  const { toasts } = Toast.useToastManager();
  return toasts.filter((item) => item.transitionStatus !== "ending" && !item.limited).length;
}

/**
 * `corner` (the default): bottom right, one toast over the other. `docked`: where the app says with
 * `--toast-dock-bottom`, `--toast-dock-x` and `--toast-dock-width` (it follows them), as a pile: the
 * newest in front, each older one a step (`--pile-step`, 10px by default) higher and smaller, its
 * words hidden. It does not open; a toast goes with its close button or a swipe to the side.
 */
export type ToasterPlacement = "corner" | "docked";

export function Toaster({ placement = "corner" }: { placement?: ToasterPlacement } = {}) {
  const provided = useContext(Provided);
  const toaster = (
    <Toast.Portal>
      <Toast.Viewport
        // A surface that closes on a press outside (the floating agent) leaves a toast's press alone.
        data-toaster
        data-placement={placement}
        className={VIEWPORT[placement]}
      >
        <ToastList placement={placement} />
      </Toast.Viewport>
    </Toast.Portal>
  );
  return provided ? toaster : <Toast.Provider toastManager={manager}>{toaster}</Toast.Provider>;
}

const VIEWPORT: Record<ToasterPlacement, string> = {
  corner:
    "fixed right-4 bottom-4 z-toast flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 outline-none",
  // At the place and width the app gives; it moves there when they change, in the time the app
  // gives (`--toast-dock-ms`), on a drawer's curve. The toasts stand on its bottom edge.
  docked:
    "fixed bottom-[var(--toast-dock-bottom,1rem)] left-[var(--toast-dock-x,50%)] z-toast w-[var(--toast-dock-width,min(22rem,calc(100vw-2rem)))] -translate-x-1/2 outline-none transition-[bottom,left,width] [transition-duration:var(--toast-dock-ms,170ms)] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
};

const CORNER_ROOT =
  "rounded-xl border border-line bg-overlay p-3 text-fg shadow-overlay transition-[translate,opacity] duration-200 ease-enter data-starting-style:translate-y-2 data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-120 motion-reduce:transition-none";
// Docked: the glass of what floats over the page, in a pile. Each one further back is a step higher
// and smaller, at the front one's height and with its words hidden, as the app's own pile of cards
// (the floating agent's), which the toasts stand in front of when it shows. It comes in from below,
// goes with a fade, or with a swipe to the side; it never opens. Past the limit (three) it fades.
const DOCKED_ROOT = [
  "surface-glass rounded-2xl! text-fg",
  "absolute inset-x-0 bottom-0 z-[calc(10-var(--toast-index))] h-[var(--toast-frontmost-height,var(--toast-height))] origin-top touch-pan-y",
  "[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-index)*var(--pile-step,10px)*-1))_scale(calc(1-var(--toast-index)*0.05))]",
  "data-starting-style:translate-y-3 data-starting-style:scale-95 data-starting-style:opacity-0",
  "data-ending-style:opacity-0 data-limited:opacity-0",
  "data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-110%))] data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+110%))]",
  "transition-[transform,height,opacity,scale,translate] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] data-swiping:transition-none motion-reduce:transition-opacity",
].join(" ");
// Behind the front one, a toast of the pile is only its glass.
const DOCKED_CONTENT =
  "h-full overflow-hidden p-3 transition-opacity duration-200 data-behind:opacity-0 motion-reduce:transition-none";
function ToastList({ placement }: { placement: ToasterPlacement }) {
  const { toasts } = Toast.useToastManager();
  return toasts.map((item) => {
    const source = (item.data as { source?: ToastSource } | undefined)?.source;
    return (
      <Toast.Root
        key={item.id}
        toast={item}
        data-source={source}
        // Docked, a drag up or down moves the app's cards under it: a toast goes to the side.
        swipeDirection={placement === "docked" ? ["left", "right"] : undefined}
        className={placement === "docked" ? DOCKED_ROOT : CORNER_ROOT}
      >
        <Toast.Content className={placement === "docked" ? DOCKED_CONTENT : undefined}>
          <div className="flex items-start gap-2.5">
            <ToneIcon tone={item.type as ToastTone | undefined} />
            {/* Title, words and action in one column: a long text wraps under its title, and the
                action sits under the words instead of squeezing them from the right. */}
            <div className="flex min-w-0 flex-1 flex-col items-start">
              <Toast.Title className="text-ui font-medium text-pretty text-fg" />
              <Toast.Description className="mt-0.5 text-xs text-pretty text-fg-muted" />
              <Toast.Action
                className={buttonVariants({
                  variant: "ghost",
                  size: "sm",
                  className: "-ml-2 mt-1.5 empty:hidden",
                })}
              />
            </div>
            <Toast.Close
              aria-label="Dismiss"
              className="-mt-0.5 -mr-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
            >
              <X className="size-3.5" aria-hidden />
            </Toast.Close>
          </div>
        </Toast.Content>
      </Toast.Root>
    );
  });
}

function ToneIcon({ tone }: { tone: ToastTone | undefined }) {
  if (tone === "success")
    return <CheckCircle2 aria-hidden className="mt-px size-4 shrink-0 text-success" />;
  if (tone === "danger")
    return <CircleAlert aria-hidden className="mt-px size-4 shrink-0 text-danger" />;
  return <Info aria-hidden className="mt-px size-4 shrink-0 text-fg-subtle" />;
}
