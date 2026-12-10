import { buttonVariants } from "@ratel/design-system/button-variants";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { TabNavSkeleton } from "@ratel/design-system/tabs";
import { AGENT_SECTIONS } from "@/lib/agents/sections";

/** Keys for n placeholders that never move. */
function slots(count: number): string[] {
  return Array.from({ length: count }, (_, n) => `slot-${n}`);
}

/**
 * The Agent tab's chat while it loads (AgentTab): the thread list under its real title, the
 * chat's header with the other sections, then an empty chat.
 */
export function AgentChatSkeleton() {
  return (
    <div data-page className="flex h-[calc(100dvh-var(--support-bar,0px))] min-h-0">
      <span role="status" className="sr-only">
        Loading the agent…
      </span>
      <aside className="flex w-72 shrink-0 flex-col border-r border-line" aria-label="Threads">
        <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-2">
          <h1 className="text-lg font-semibold text-fg">Agent</h1>
          <Skeleton className="h-7 w-16" />
        </div>
        <div aria-hidden className="flex flex-col gap-2 px-4 pb-2">
          {slots(6).map((slot) => (
            <Skeleton key={slot} className="h-10 w-full" />
          ))}
        </div>
      </aside>
      <section className="flex min-w-0 flex-1 flex-col" aria-label="Chat">
        <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-line px-6">
          <TextPlaceholder className="w-40" />
          <nav aria-label="Agent sections" className="flex items-center gap-1">
            {AGENT_SECTIONS.filter((section) => section.id !== "chat").map((section) => (
              <span key={section.id} className={buttonVariants({ variant: "ghost", size: "sm" })}>
                {section.label}
              </span>
            ))}
          </nav>
        </header>
      </section>
    </div>
  );
}

/**
 * Routines, Memory or Usage while it loads: the real title and tabs, the current one selected,
 * the description waiting on the project's name.
 */
export function AgentSectionSkeleton({ section }: { section: "routines" | "memory" | "usage" }) {
  return (
    <Page>
      <span role="status" className="sr-only">
        Loading the agent…
      </span>
      <PageHeader
        title="Agent"
        description={<TextPlaceholder className="w-96" />}
        tabs={
          <TabNavSkeleton
            label="Agent sections"
            labels={AGENT_SECTIONS.map(({ label }) => label)}
            active={AGENT_SECTIONS.findIndex(({ id }) => id === section)}
          />
        }
      />
      <PageBody>
        <div aria-hidden className="flex flex-col gap-3">
          {slots(5).map((slot) => (
            <Skeleton key={slot} className="h-16 w-full" />
          ))}
        </div>
      </PageBody>
    </Page>
  );
}
