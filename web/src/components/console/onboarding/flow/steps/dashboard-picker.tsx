"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Input, Textarea } from "@ratel/design-system/input";
import { toast } from "@ratel/design-system/toast";
import { Check, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { changeDashboardAction } from "@/app/(console)/project/[projectId]/dashboards/actions";
import {
  draftWidgetsAction,
  setAskOutcomeAction,
} from "@/app/(console)/project/[projectId]/dashboards/ask-actions";
import {
  type DashboardChoice,
  dashboardTitleFrom,
  ownDashboardName,
} from "@/lib/console/onboarding/flow/dashboard-choices";
import type { RangePreset } from "@/lib/synthesis/dashboard";
import { draftedDashboard } from "@/lib/views/ask/build";
import type { DraftedWidget } from "@/lib/views/ask/domain";
import { dismissStarterDraft, useStarterDraft } from "../starter-drafts";
import { StepCta } from "../step-cta";
import { AgentDraftNote } from "./agent-draft-note";
import { ChoiceOption } from "./choice-option";

/** The choice of the dashboard drafted from the person's words. */
const DRAFT = "draft";

type Draft = {
  /** The project agent drafted it from the project's description (`useStarterDraft`). */
  fromAgent?: boolean;
  askId: string;
  widgets: DraftedWidget[];
  range: RangePreset | null;
  /** The charts the person keeps, by index. */
  kept: boolean[];
  /** Charts the draft could not make: named by count only. */
  leftOut: number;
};

/**
 * The dashboards step done in place, with nothing to write: the step opens on the project agent's
 * draft, or else on two or three templates of the templates page with the first one chosen, so
 * one click adds a dashboard. "Describe your own" opens the field: the project's model drafts the
 * charts from the person's words (`draftWidgetsAction`), and the person names the dashboard and
 * picks the charts to keep. Nothing is made until "Add
 * dashboard", with the dashboards page's own action; then the flow goes on. No query shows: a
 * chart is its title. With a project description, the step opens on the project agent's draft
 * (`useStarterDraft`) until the person generates another or starts over. Without a model the
 * field is a name, and the dashboard starts empty.
 */
export function DashboardPicker({
  projectId,
  nextHref,
  choices,
  describe,
}: {
  projectId: string;
  nextHref: string;
  /** The templates the step shows (`dashboardChoices`). */
  choices: readonly DashboardChoice[];
  /** Whether this deployment can draft from words (`askConfigured`). */
  describe: boolean;
}) {
  const router = useRouter();
  const [canDescribe, setCanDescribe] = useState(describe);
  const [words, setWords] = useState("");
  const [title, setTitle] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [chosen, setPicked] = useState<string>(DRAFT);
  const [adding, setAdding] = useState(false);
  // The field to describe a dashboard is closed at first: a person who just arrived picks, and
  // writes only when they ask to.
  const [describing, setDescribing] = useState(false);
  const field = useId();
  // The newest ask: an older answer that comes back later is dropped.
  const asking = useRef(0);
  const agent = useStarterDraft(projectId, "dashboard");
  const agentDraft = agent?.status === "ready" ? agent.draft : undefined;
  // The agent's draft opens the review once, when the person has no draft of their own yet.
  useEffect(() => {
    if (!agentDraft) return;
    setDraft(
      (current) =>
        current ?? {
          fromAgent: true,
          askId: agentDraft.askId,
          widgets: agentDraft.widgets,
          range: agentDraft.range,
          kept: agentDraft.widgets.map(() => true),
          leftOut: agentDraft.leftOut,
        },
    );
    setTitle((current) => current || agentDraft.title);
  }, [agentDraft]);
  // With no draft and no template there is nothing to pick: the field is then the step.
  const writing = describing || (choices.length === 0 && !draft && agent?.status !== "pending");
  // With nothing drafted and the field closed, the first template is chosen: one click adds it.
  const preset = canDescribe && !writing && !draft ? (choices[0]?.id ?? DRAFT) : DRAFT;
  // A refresh can bring a shorter list: a template no longer on it falls back to the preset.
  const picked = choices.some((item) => item.id === chosen) ? chosen : preset;
  const keptWidgets = draft ? draft.widgets.filter((_, index) => draft.kept[index]) : [];
  const name = ownDashboardName(canDescribe ? title : words);
  const ready =
    picked !== DRAFT || (canDescribe ? draft !== null && keptWidgets.length > 0 && !!name : !!name);

  async function generate() {
    const text = words.trim();
    if (!text || drafting) return;
    const ask = ++asking.current;
    setDrafting(true);
    setProblem(null);
    setPicked(DRAFT);
    try {
      const result = await draftWidgetsAction(projectId, {
        target: "dashboard",
        dashboardId: null,
        words: text,
        range: { from: "", to: "" },
      });
      if (ask !== asking.current) {
        if (result.status === "drafted")
          void setAskOutcomeAction(projectId, result.askId, "discarded");
        return;
      }
      if (result.status === "not_set_up") {
        setCanDescribe(false);
        return;
      }
      if (result.status !== "drafted") {
        setProblem(result.message);
        return;
      }
      // Another ask replaces the draft; the agent's does not come back.
      if (draft) void setAskOutcomeAction(projectId, draft.askId, "discarded");
      if (draft?.fromAgent) dismissStarterDraft(projectId, "dashboard");
      if (result.widgets.length === 0) {
        void setAskOutcomeAction(projectId, result.askId, "discarded");
        setDraft(null);
        setProblem("No chart could be made from that. Say it in other words, or pick a template.");
        return;
      }
      setDraft({
        askId: result.askId,
        widgets: result.widgets,
        range: result.range,
        kept: result.widgets.map(() => true),
        leftOut: result.refused.length,
      });
      setTitle((current) => current || dashboardTitleFrom(text));
    } catch {
      if (ask === asking.current) setProblem("Could not generate the dashboard. Try again.");
    } finally {
      if (ask === asking.current) setDrafting(false);
    }
  }

  async function add() {
    if (!ready) return;
    setAdding(true);
    let moved = false;
    try {
      const fromDraft = picked === DRAFT && canDescribe && draft && name;
      const result = await changeDashboardAction(
        fromDraft
          ? {
              projectId,
              action: "import",
              document: draftedDashboard(name, keptWidgets, draft.range),
            }
          : picked === DRAFT
            ? { projectId, action: "create", name: name ?? "" }
            : { projectId, action: "create-template", template: picked },
      );
      if (!result.ok) {
        toast({
          title: "Couldn't add the dashboard",
          description: plainDashboardError(result.error),
          tone: "danger",
        });
        return;
      }
      if (draft) {
        const outcome = !fromDraft
          ? "discarded"
          : keptWidgets.length === draft.widgets.length
            ? "kept"
            : "edited";
        void setAskOutcomeAction(projectId, draft.askId, outcome);
      }
      router.push(nextHref);
      moved = true;
    } finally {
      // Kept on after a success: the button stays off until the next step replaces the card.
      if (!moved) setAdding(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <fieldset className="flex flex-col gap-5" disabled={adding}>
        <legend className="sr-only">Dashboard</legend>
        {canDescribe ? (
          <div
            className={cn(
              "flex flex-col gap-3 transition-opacity",
              picked !== DRAFT && "opacity-60",
            )}
          >
            {agent?.status === "pending" && !draft ? <AgentDraftNote pending /> : null}
            {writing ? (
              <>
                <label htmlFor={field} className="text-sm font-medium text-fg-muted">
                  Describe the dashboard
                </label>
                <Textarea
                  id={field}
                  value={words}
                  onChange={(event) => setWords(event.currentTarget.value)}
                  onFocus={() => setPicked(DRAFT)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void generate();
                  }}
                  placeholder="Cost and errors by model, and the slowest tools."
                  maxLength={500}
                  className="min-h-20"
                />
                <Button
                  variant="secondary"
                  className="self-start"
                  loading={drafting}
                  disabled={!words.trim()}
                  onClick={generate}
                >
                  <Sparkles aria-hidden className="size-4" />
                  {draft ? "Generate again" : "Generate"}
                </Button>
              </>
            ) : null}
            {problem ? (
              <p role="status" className="text-xs text-fg-subtle">
                {problem}
              </p>
            ) : null}
            {draft?.fromAgent && picked === DRAFT ? (
              <AgentDraftNote
                pending={false}
                onDismiss={() => {
                  dismissStarterDraft(projectId, "dashboard");
                  void setAskOutcomeAction(projectId, draft.askId, "discarded");
                  setDraft(null);
                  setTitle("");
                }}
              />
            ) : null}
            {draft && picked === DRAFT ? (
              <DraftReview
                draft={draft}
                title={title}
                onTitle={setTitle}
                onKeep={(index) =>
                  setDraft({
                    ...draft,
                    kept: draft.kept.map((kept, at) => (at === index ? !kept : kept)),
                  })
                }
              />
            ) : null}
          </div>
        ) : (
          <Input
            aria-label="Dashboard name"
            autoComplete="off"
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            data-form-type="other"
            value={words}
            onChange={(event) => setWords(event.currentTarget.value)}
            onFocus={() => setPicked(DRAFT)}
            placeholder="Support desk"
            maxLength={80}
          />
        )}
        {/* The templates give way to the project agent's draft while it shows: one thing to decide
            at a time. "Start over" brings them back. */}
        {choices.length > 0 && !(draft?.fromAgent && picked === DRAFT) ? (
          <div className="flex flex-col gap-2">
            {writing ? (
              <p className="text-xs font-medium text-fg-subtle">Or start from a template</p>
            ) : null}
            {choices.map((choice) => (
              <ChoiceOption
                key={choice.id}
                group="dashboard"
                selected={choice.id === picked}
                onSelect={() => setPicked(choice.id)}
                value={choice.id}
                name={choice.name}
                detail={choice.description}
                note={
                  choice.missing.length > 0
                    ? `${choice.missing.join(". ")}. It fills in once the data arrives.`
                    : undefined
                }
              />
            ))}
          </div>
        ) : null}
        {canDescribe && !writing ? (
          <button
            type="button"
            onClick={() => {
              setDescribing(true);
              setPicked(DRAFT);
            }}
            className="self-start text-ui text-fg-subtle underline-offset-4 transition-colors duration-120 hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
          >
            Describe your own
          </button>
        ) : null}
      </fieldset>
      <StepCta>
        <Button variant="primary" loading={adding} disabled={!ready} onClick={add}>
          Add dashboard
        </Button>
      </StepCta>
    </div>
  );
}

/** The drafted dashboard before it is made: its name and the charts to keep, by title only. */
function DraftReview({
  draft,
  title,
  onTitle,
  onKeep,
}: {
  draft: Draft;
  title: string;
  onTitle: (title: string) => void;
  onKeep: (index: number) => void;
}) {
  const nameField = useId();
  return (
    <div className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-line/60">
      <label htmlFor={nameField} className="text-sm font-medium text-fg-muted">
        Name
      </label>
      <Input
        id={nameField}
        autoComplete="off"
        data-1p-ignore
        data-lpignore="true"
        data-bwignore
        data-form-type="other"
        value={title}
        onChange={(event) => onTitle(event.currentTarget.value)}
        maxLength={80}
      />
      <ul aria-label="Charts" className="flex flex-col gap-1">
        {draft.widgets.map((widget, index) => (
          <li key={`${widget.title}|${widget.query.text}`}>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-1 py-1 text-ui text-fg hover:bg-hover/60">
              <input
                type="checkbox"
                className="peer sr-only"
                checked={draft.kept[index] ?? false}
                onChange={() => onKeep(index)}
              />
              <span
                aria-hidden
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded ring-1 peer-focus-visible:ring-2 peer-focus-visible:ring-focus",
                  draft.kept[index] ? "bg-accent text-accent-fg ring-accent" : "ring-fg-faint",
                )}
              >
                {draft.kept[index] ? <Check className="size-3" strokeWidth={2.5} /> : null}
              </span>
              <span className={cn("min-w-0 truncate", !draft.kept[index] && "text-fg-subtle")}>
                {widget.title}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {draft.leftOut > 0 ? (
        <p className="text-xs text-fg-subtle">
          {`${draft.leftOut} more ${draft.leftOut === 1 ? "chart" : "charts"} could not be made.`}
        </p>
      ) : null}
    </div>
  );
}

/** A save error as the person reads it: one that names a query or its text is said plainly. */
function plainDashboardError(error: string): string {
  return /\b(rql|sql|select|query|compile|column|syntax)\b/i.test(error)
    ? "Could not add the dashboard. Try again."
    : error;
}
