import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { cn } from "../cn";
import { DIM_FOR_BODY } from "./pending-reach";

/**
 * A parent page. Without `href` it reads as plain text: a skeleton's crumb, drawn before the page
 * knows its project, whose label may be a `TextPlaceholder` where the words are data.
 */
export type Crumb = { label: ReactNode; href?: string };

export type PageHeaderProps = {
  /** The page's one `h1`. */
  title: ReactNode;
  /** Parent pages for nested views ("Traces / Run 8f3a"). */
  crumbs?: readonly Crumb[];
  /** At most one sentence. Teach with the content, not here. */
  description?: ReactNode;
  /** Right side: the time window, then secondary actions, then the one primary action. */
  actions?: ReactNode;
  /** A `TabNav` for pages with sections. */
  tabs?: ReactNode;
  className?: string;
  /** Classes merged over the title's own, for a page that sets its type apart. */
  titleClassName?: string;
  /** Classes merged over the description's own. */
  descriptionClassName?: string;
};

/**
 * Every page starts here (DESIGN.md, Layout): a 52 px bar with the title on
 * the left and actions on the right, an optional sentence, and tabs below. No
 * eyebrow, no intro paragraph.
 */
export function PageHeader({
  title,
  crumbs,
  description,
  actions,
  tabs,
  className,
  titleClassName,
  descriptionClassName,
}: PageHeaderProps) {
  return (
    <header className={cn("border-b border-line px-5 lg:px-8", className)}>
      <div className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2 py-2">
        {/* The basis keeps the title readable: past it, the actions wrap below. */}
        <div className="flex min-w-0 flex-1 basis-48 items-center gap-1.5">
          {crumbs?.map((crumb, index) => (
            // A trail is short and fixed per page; its position is its identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: a label may be a placeholder, an href absent.
            <Fragment key={index}>
              {crumb.href ? (
                <Link
                  href={crumb.href}
                  className="shrink-0 rounded-md text-sm text-fg-subtle outline-none hover:text-fg-muted focus-visible:ring-2 focus-visible:ring-focus"
                >
                  {crumb.label}
                </Link>
              ) : (
                // A skeleton's crumb: the same words in the same place, before the page knows its project.
                <span data-slot="breadcrumb" className="shrink-0 text-sm text-fg-subtle">
                  {crumb.label}
                </span>
              )}
              <span aria-hidden className="text-sm text-fg-faint">
                /
              </span>
            </Fragment>
          ))}
          <h1
            className={cn(
              "min-w-0 truncate text-base font-semibold tracking-tight text-fg",
              titleClassName,
            )}
          >
            {title}
          </h1>
        </div>
        {actions ? (
          <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div>
        ) : null}
      </div>
      {description ? (
        <p className={cn("-mt-1 max-w-3xl pb-3 text-sm text-fg-muted", descriptionClassName)}>
          {description}
        </p>
      ) : null}
      {tabs ? <div className="pb-2">{tabs}</div> : null}
    </header>
  );
}

/**
 * The padded body under a PageHeader. `wide` for tables, maps and Traces. It dims while a control
 * in the header reloads it (`reach="body"`, pending-reach.ts).
 */
export function PageBody({
  children,
  wide = false,
  className,
}: {
  children: ReactNode;
  wide?: boolean;
  className?: string;
}) {
  return (
    <div
      data-slot="page-body"
      className={cn(
        "flex flex-col gap-8 px-5 pt-6 pb-24 lg:px-8",
        !wide && "max-w-[75rem]",
        DIM_FOR_BODY,
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * The root of every v2 page. Marks the page as owning its edges, so the shell
 * drops the padding it keeps for v1 screens, and stacks header and body.
 */
export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div data-page="v2" className={cn("flex min-h-full flex-1 flex-col", className)}>
      {children}
    </div>
  );
}
