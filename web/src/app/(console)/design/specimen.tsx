import type { ReactNode } from "react";

/** One component group of the gallery: a heading and its specimens. */
export function GallerySection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={`design-${id}`} className="flex flex-col gap-4">
      <h2 id={`design-${id}`} className="text-base font-semibold text-fg">
        {title}
      </h2>
      <div className="flex flex-col divide-y divide-line rounded-lg border border-line">
        {children}
      </div>
    </section>
  );
}

/** One component, named on the left, its states on the right. */
export function Specimen({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid gap-3 p-4 md:grid-cols-[10rem_1fr]">
      <h3 className="font-mono text-xs text-fg-subtle">{name}</h3>
      <div className="flex min-w-0 flex-wrap items-start gap-4">{children}</div>
    </div>
  );
}

/** One state of a component, captioned below it. */
export function State({ label, children }: { label: string; children: ReactNode }) {
  return (
    <figure className="flex min-w-0 flex-col gap-1.5">
      {children}
      <figcaption className="text-xs text-fg-faint">{label}</figcaption>
    </figure>
  );
}
