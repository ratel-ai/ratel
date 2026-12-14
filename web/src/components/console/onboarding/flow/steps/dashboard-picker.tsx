"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Input, Textarea } from "@ratel/design-system/input";
import { toast } from "@ratel/design-system/toast";
import { Check, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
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
import { StepCta } from "../step-cta";
import { ChoiceOption } from "./choice-option";

/** The choice of the dashboard drafted from the person's words. */
const DRAFT = "draft";

type Draft = {
  askId: string;
  widgets: DraftedWidget[];
  range: RangePreset | null;
  /** The charts the person keeps, by index. */
  kept: boolean[];
  /** Charts the draft could not make: named by count only. */
  leftOut: number;
};

/**
 * The dashboards step done in place: the person describes the dashboard first, the project's
 * model drafts its charts (`draftWidgetsAction`), and the person names it and picks the charts to
 * keep. Under the field, two or three templates of the templates page. Nothing is made until "Add
 * dashboard", with the dashboards page's own action; then the flow goes on. No query shows: a
 * chart is its title. Without a model the field is a name, and the dashboard starts empty.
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
  // A refresh can bring a shorter list: a template no longer on it falls back to the field.
  const picked = choices.some((item) => item.id === chosen) ? chosen : DRAFT;
  const keptWidgets = draft ? draft.widgets.filter((_, index) => draft.kept[index]) : [];
  const name = ownDashboardName(canDescribe ? title : words);
  const ready =
    picked !== DRAFT || (canDescribe ? draft !== null && keptWidgets.length > 0 && !!name : !!name);

  async function generate() {
    const text = words.trim();
    if (!text) return;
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
      if (result.status === "not_set_up") {
        setCanDescribe(false);
        return;
      }
      if (result.status !== "drafted") {
        setProblem(result.message);
        return;
      }
      // Another ask replaces the draft.
      if (draft) void setAskOutcomeAction(projectId, draft.askId, "discarded");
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
    } finally {
      setDrafting(false);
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
        toast({ title: "Couldn't add the dashboard", description: result.error, tone: "danger" });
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
            <Textarea
              aria-label="Describe the dashboard"
              autoFocus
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
            {problem ? (
              <p role="status" className="text-xs text-fg-subtle">
                {problem}
              </p>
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
        {choices.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-xs font-medium text-fg-subtle">Or start from a template</p>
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
  return (
    <div className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-line/60">
      <Input
        aria-label="Dashboard name"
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
      <p className="text-xs text-fg-subtle">
        {draft.leftOut > 0
          ? `${draft.leftOut} more ${draft.leftOut === 1 ? "chart" : "charts"} could not be made. Change anything before you add it.`
          : "Change anything before you add it."}
      </p>
    </div>
  );
}
