"use client";

import { Toast } from "@base-ui/react/toast";
import { CheckCircle2, CircleAlert, Info, X } from "lucide-react";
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

/**
 * `corner` (the default): bottom right. `docked`: centred at the bottom, where the app says with
 * `--toast-dock-bottom`, `--toast-dock-x` and `--toast-dock-width` (it follows them), or inside
 * `container` when one is given, in its flow.
 */
export type ToasterPlacement = "corner" | "docked";

export function Toaster({
  placement = "corner",
  container,
}: {
  placement?: ToasterPlacement;
  /** Docked only: the element the toasts show in, as a strip in its flow. */
  container?: HTMLElement | null;
} = {}) {
  const docked = placement === "docked";
  const inside = docked && Boolean(container);
  return (
    <Toast.Provider toastManager={manager}>
      <Toast.Portal container={inside ? container : undefined}>
        <Toast.Viewport
          // A surface that closes on a press outside (the floating agent) leaves a toast's press alone.
          data-toaster
          data-placement={inside ? "inside" : placement}
          className={
            inside
              ? "flex w-full flex-col gap-2 outline-none"
              : docked
                ? // Over the docked object, at its width; it moves with it when that grows or shrinks,
                  // in the time the app gives (`--toast-dock-ms`), on a drawer's curve.
                  "fixed bottom-[var(--toast-dock-bottom,1rem)] left-[var(--toast-dock-x,50%)] z-toast flex w-[var(--toast-dock-width,min(22rem,calc(100vw-2rem)))] -translate-x-1/2 flex-col gap-2 outline-none transition-[bottom,left,width] [transition-duration:var(--toast-dock-ms,170ms)] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
                : "fixed right-4 bottom-4 z-toast flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 outline-none"
          }
        >
          <ToastList docked={docked} />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}

const CORNER_ROOT =
  "rounded-xl border border-line bg-overlay p-3 text-fg shadow-overlay transition-[translate,opacity] duration-200 ease-enter data-starting-style:translate-y-2 data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-120 motion-reduce:transition-none";
// Docked: the glass of what floats over the page, round like the agent it sits on. With reduced
// motion it only fades.
const DOCKED_ROOT =
  "surface-glass rounded-2xl! p-3 text-fg transition-[opacity,scale,translate] duration-200 ease-enter data-ending-style:opacity-0 data-ending-style:duration-120 motion-reduce:transition-opacity";
// An agent's toast grows out of the agent's top edge, a little, so its words keep their shape; the
// others only fade, in the same place.
const FROM_AGENT =
  "origin-bottom data-starting-style:translate-y-1.5 data-starting-style:scale-y-[0.85] data-starting-style:opacity-0";
const FADE_IN = "data-starting-style:opacity-0";

function ToastList({ docked }: { docked: boolean }) {
  const { toasts } = Toast.useToastManager();
  return toasts.map((item) => (
    <Toast.Root
      key={item.id}
      toast={item}
      data-source={(item.data as { source?: ToastSource } | undefined)?.source}
      className={
        docked
          ? `${DOCKED_ROOT} ${(item.data as { source?: ToastSource } | undefined)?.source === "agent" ? FROM_AGENT : FADE_IN}`
          : CORNER_ROOT
      }
    >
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
    </Toast.Root>
  ));
}

function ToneIcon({ tone }: { tone: ToastTone | undefined }) {
  if (tone === "success")
    return <CheckCircle2 aria-hidden className="mt-px size-4 shrink-0 text-success" />;
  if (tone === "danger")
    return <CircleAlert aria-hidden className="mt-px size-4 shrink-0 text-danger" />;
  return <Info aria-hidden className="mt-px size-4 shrink-0 text-fg-subtle" />;
}
