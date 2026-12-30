"use client";

import { IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Pause, Play } from "lucide-react";
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { useRefreshWhile } from "@/components/console/evals/use-refresh-while";
import type { AgentMap as AgentMapModel, MapPart } from "@/lib/views/harness/map-model";
import { type NodeId, PLACES, stepsOf, WIRES, type WireId } from "./map-layout";
import { useMapSteps } from "./use-map-steps";

/**
 * The agent as a picture: its parts, a light that runs through them in the order of a run, and a
 * count on each part that has suggestions. Each part is a link to its own page. On a narrow screen
 * it is a list in the same order (`harness-map.css`).
 */
export function AgentMap({ map }: { map: AgentMapModel }) {
  const steps = stepsOf(map);
  const { step, paused, toggle } = useMapSteps(steps.length);
  const now = step === null ? null : steps[step];
  useRefreshWhile(map.parts.some(({ work }) => work !== null));
  const lit = (id: NodeId) => now?.nodes.includes(id) ?? false;
  return (
    <section
      aria-label="Your agent"
      className="harness-map dot-grid rounded-lg border border-line"
      data-agent-map=""
    >
      <div className="harness-map-stage">
        <div
          aria-hidden
          className="harness-map-loop rounded-lg border border-dashed border-line-active"
        >
          <span className="absolute bottom-1.5 left-3 text-xs text-fg-subtle">Agent loop</span>
        </div>
        <svg aria-hidden viewBox="0 0 1080 520" className="harness-map-wires">
          {(Object.entries(WIRES) as Array<[WireId, string]>).map(([id, path]) => {
            const on = now?.wires.includes(id) ? "" : undefined;
            return (
              <g key={id}>
                <path className="harness-wire" d={path} data-lit={on} />
                <circle
                  r="5"
                  className="harness-light"
                  data-lit={on}
                  style={{ offsetPath: `path("${path}")` }}
                />
              </g>
            );
          })}
        </svg>
        <Message map={map} />
        <ol className="harness-map-parts">
          <Place id="user" lit={lit("user")}>
            <End title="User" fact={map.user} />
          </Place>
          {IN_ORDER.flatMap((id) => map.parts.filter((part) => part.id === id)).map((part) => (
            <Place key={part.id} id={part.id} lit={lit(part.id)}>
              <PartLink part={part} />
            </Place>
          ))}
          <Place id="answer" lit={lit("answer")}>
            <End title="Answer" fact={map.answer} />
          </Place>
        </ol>
        <div className="harness-map-caption items-center gap-1.5 text-xs text-fg-muted">
          {toggle ? (
            <IconButton
              size="icon-sm"
              label={paused ? "Play" : "Pause"}
              icon={paused ? <Play aria-hidden /> : <Pause aria-hidden />}
              onClick={toggle}
            />
          ) : null}
          <p aria-hidden data-caption="">
            {now ? now.text : steps.map(({ text }) => `${text}.`).join(" ")}
          </p>
        </div>
        <p className="sr-only">
          How your agent runs: {steps.map(({ text }) => `${text}.`).join(" ")}
        </p>
      </div>
    </section>
  );
}

/** The order of a run, which is the order of the list and of the Tab key. */
const IN_ORDER = ["prompt", "playbook", "skills", "llm", "tools", "calls"] as const;

function Place({ id, lit, children }: { id: NodeId; lit: boolean; children: ReactNode }) {
  const { x, y, w, h } = PLACES[id];
  return (
    <li
      className="harness-part"
      data-part={id}
      data-lit={lit ? "" : undefined}
      style={{ "--x": x, "--y": y, "--w": w, "--h": h } as CSSProperties}
    >
      {children}
    </li>
  );
}

/** An end of the run. It does not open. */
function End({ title, fact }: { title: string; fact: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg border border-dashed border-line-active bg-app px-3 py-2.5">
      <span className="text-sm font-semibold text-fg">{title}</span>
      <span className="text-xs text-fg-muted">{fact}</span>
    </div>
  );
}

function PartLink({ part }: { part: MapPart }) {
  const { id, title, href, name, fact, known, suggestions, work } = part;
  const count = suggestions.length;
  return (
    <Link
      href={href}
      className={cn(
        "flex flex-col gap-0.5 rounded-lg border bg-raised px-3 py-2.5 shadow-card outline-none hover:border-fg-subtle hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-app",
        id === "llm" ? "justify-center border-line-active" : "border-line-strong",
      )}
    >
      <span
        className={cn(
          id === "llm" && name ? "text-xs text-fg-muted" : "text-sm font-semibold text-fg",
        )}
      >
        {title}
      </span>
      {name ? <span className="truncate font-pixel text-lg text-fg">{name}</span> : null}
      {work ? (
        <span className="flex shrink-0 flex-col gap-1.5 text-xs text-fg-muted" data-work="">
          <span className="line-clamp-2">
            {work.label}: {work.text}
          </span>
          {work.share === null ? null : (
            <span aria-hidden className="h-1 shrink-0 overflow-hidden rounded-full bg-mark-track">
              <span
                className="block h-full rounded-full bg-accent-mark"
                style={{ width: `${work.share * 100}%` }}
              />
            </span>
          )}
        </span>
      ) : (
        <span className={cn("line-clamp-2 text-xs", known ? "text-fg-muted" : "text-fg-subtle")}>
          {fact}
        </span>
      )}
      {count > 0 ? (
        <>
          <span
            aria-hidden
            data-count={count}
            className="absolute -top-2.5 -right-2 grid h-6 min-w-6 place-items-center rounded-full bg-accent-mark px-1.5 text-xs font-semibold text-on-accent-mark tabular-nums"
          >
            {count}
          </span>
          <span className="sr-only">, {count === 1 ? "1 suggestion" : `${count} suggestions`}</span>
        </>
      ) : null}
    </Link>
  );
}

/** The newest result that waits for a person, or that nothing waits. */
function Message({ map }: { map: AgentMapModel }) {
  const { ready } = map;
  if (ready) {
    return (
      <Link
        href={ready.href}
        data-ready=""
        className="harness-map-ready harness-ready-enter flex flex-col gap-0.5 rounded-lg border border-accent-mark/50 bg-raised px-3 py-2.5 text-xs text-fg-muted shadow-card outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
      >
        <span className="text-ui font-semibold text-fg">{ready.title}</span>
        <span>{ready.text} Open it.</span>
      </Link>
    );
  }
  if (map.parts.some(({ suggestions }) => suggestions.length > 0)) return null;
  return (
    <p className="harness-map-ready text-xs text-fg-muted" data-no-suggestions="">
      {!map.fixesComplete
        ? "Some fixes could not be read, so a part can have a suggestion that you do not see here."
        : map.hasTraces
          ? "No suggestions now. A run can find a better prompt or playbook."
          : "No suggestions yet. They come from your traces."}
    </p>
  );
}
