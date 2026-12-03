"use client";

import { cn } from "@ratel/design-system/cn";
import type { ComponentProps } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * The agent's answer as formatted text: paragraphs, lists, bold, inline code, code blocks, links
 * and GitHub tables. The model writes Markdown, so a plain `<p>` showed raw pipes and stars.
 *
 * Safe by construction: react-markdown builds React elements and drops raw HTML, images are not
 * drawn (a model could point one at any host), and a link opens in a new tab without the opener.
 */
export function AgentMarkdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-3 text-ui text-fg", className)}>
      <Markdown remarkPlugins={[remarkGfm]} components={COMPONENTS} disallowedElements={["img"]}>
        {text}
      </Markdown>
    </div>
  );
}

const COMPONENTS: Components = {
  p: ({ node: _node, ...props }) => <p className="leading-relaxed" {...props} />,
  strong: ({ node: _node, ...props }) => <strong className="font-semibold text-fg" {...props} />,
  em: ({ node: _node, ...props }) => <em className="italic" {...props} />,
  h1: ({ node: _node, ...props }) => <h3 className="text-base font-semibold" {...props} />,
  h2: ({ node: _node, ...props }) => <h3 className="text-base font-semibold" {...props} />,
  h3: ({ node: _node, ...props }) => <h4 className="font-semibold" {...props} />,
  h4: ({ node: _node, ...props }) => <h4 className="font-semibold" {...props} />,
  ul: ({ node: _node, ...props }) => (
    <ul className="flex list-disc flex-col gap-1 pl-5 marker:text-fg-subtle" {...props} />
  ),
  ol: ({ node: _node, ...props }) => (
    <ol className="flex list-decimal flex-col gap-1 pl-5 marker:text-fg-subtle" {...props} />
  ),
  li: ({ node: _node, ...props }) => <li className="leading-relaxed" {...props} />,
  blockquote: ({ node: _node, ...props }) => (
    <blockquote className="border-l-2 border-line-strong pl-3 text-fg-muted" {...props} />
  ),
  hr: () => <hr className="border-line" />,
  a: ({ node: _node, href, ...props }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-accent-mark underline-offset-2 hover:underline"
      {...props}
    />
  ),
  code: ({ node: _node, className, ...props }) => <Code className={className} {...props} />,
  pre: ({ node: _node, ...props }) => (
    <pre
      className="overflow-x-auto rounded-md border border-line bg-raised p-3 font-mono text-xs leading-relaxed [&_code]:bg-transparent [&_code]:p-0"
      {...props}
    />
  ),
  table: ({ node: _node, ...props }) => (
    <div className="overflow-x-auto rounded-md border border-line">
      <table className="w-full border-collapse text-left text-ui tabular-nums" {...props} />
    </div>
  ),
  thead: ({ node: _node, ...props }) => <thead className="bg-raised" {...props} />,
  th: ({ node: _node, ...props }) => (
    <th
      className="border-b border-line px-3 py-1.5 text-xs font-medium whitespace-nowrap text-fg-muted"
      {...props}
    />
  ),
  td: ({ node: _node, ...props }) => (
    <td className="border-t border-line px-3 py-1.5 align-top first:border-t-0" {...props} />
  ),
  tr: ({ node: _node, ...props }) => <tr className="[&:first-child>td]:border-t-0" {...props} />,
};

/** Inline code; a fenced block keeps its `language-*` class and the `pre` styles. */
function Code({ className, ...props }: ComponentProps<"code">) {
  return (
    <code
      className={cn("rounded bg-raised px-1 py-0.5 font-mono text-[0.85em] text-fg", className)}
      {...props}
    />
  );
}
