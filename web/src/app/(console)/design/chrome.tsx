import { Button, IconButton } from "@ratel/design-system/button";
import { PageHeader } from "@ratel/design-system/page-header";
import { TabNav } from "@ratel/design-system/tabs";
import {
  ArrowUpRight,
  Bell,
  Check,
  CircleAlert,
  Clock,
  Copy,
  Download,
  HeartPulse,
  House,
  Plus,
  Search,
  Settings,
} from "lucide-react";
import type { ReactNode } from "react";
import { GallerySection, Specimen, State } from "./specimen";

/** The page's own chrome: its header, crumbs and section tabs. */
export function ChromeGallery() {
  return (
    <GallerySection id="chrome" title="Page chrome">
      <Specimen name="PageHeader">
        <div className="flex w-full flex-col gap-4">
          <State label="title, description and actions">
            <Frame>
              <PageHeader
                title="Agent health"
                description="How often your agent finishes what people ask."
                actions={
                  <>
                    <Button variant="ghost">Share</Button>
                    <Button variant="primary">Run readings</Button>
                  </>
                }
              />
            </Frame>
          </State>
          <State label="crumbs and tabs">
            <Frame>
              <PageHeader
                crumbs={[{ label: "Traces", href: "#" }]}
                title="Run 8f3a"
                description="What the agent did, step by step."
                actions={<Button size="sm">Copy link</Button>}
                tabs={
                  <TabNav
                    label="Session sections"
                    tabs={[
                      { href: "/design", label: "Turns", meta: "12" },
                      { href: "/design/spans", label: "Spans" },
                      { href: "/design/logs", label: "Logs" },
                    ]}
                  />
                }
              />
            </Frame>
          </State>
        </div>
      </Specimen>
      <Specimen name="Icons">
        <State label="14 px beside text">
          <div className="flex gap-2">
            <Button>
              <Copy /> Copy prompt
            </Button>
            <Button>
              <Plus /> New widget
            </Button>
            <Button variant="ghost">
              <Download /> Export
            </Button>
          </div>
        </State>
        <State label="16 px icon-only">
          <IconButton label="Search" icon={<Search />} variant="secondary" />
        </State>
        <State label="16 px, sidebar">
          <div className="flex gap-4 text-fg-muted [&_svg]:size-4">
            <House />
            <HeartPulse />
            <Bell />
            <Settings />
            <Clock />
            <CircleAlert />
            <ArrowUpRight />
            <Check />
          </div>
        </State>
      </Specimen>
    </GallerySection>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="w-full overflow-hidden rounded-md border border-line bg-app">{children}</div>
  );
}
