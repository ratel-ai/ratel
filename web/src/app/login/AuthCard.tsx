import type { ReactNode } from "react";

/** The frame of the login and setup pages: one card in the middle of the page. */
export function AuthCard({
  eyebrow,
  title,
  children,
}: {
  eyebrow: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas px-4 py-10">
      <section className="w-full max-w-sm rounded-2xl border border-line bg-surface px-7 py-8">
        <p className="eyebrow text-coral">{eyebrow}</p>
        <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-fg">{title}</h1>
        <div className="mt-6">{children}</div>
      </section>
    </main>
  );
}
