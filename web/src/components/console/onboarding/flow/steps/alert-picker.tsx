"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Field, Input, Textarea } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { toast } from "@ratel/design-system/toast";
import { Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import {
  changeAlertAction,
  changeDestinationAction,
} from "@/app/(console)/project/[projectId]/alerts/actions";
import { draftAlertAction } from "@/app/(console)/project/[projectId]/alerts/draft-actions";
import {
  type AlertCondition,
  AlertConditionRow,
  alertConditionStart,
  conditionThreshold,
} from "@/components/console/alerts/AlertConditionFields";
import { type AlertStarter, OWN_ALERT_START } from "@/lib/console/onboarding/flow/alert-starters";
import type { AlertDraft } from "@/lib/views/alerts/types";
import {
  ALERT_WORDS_MAX,
  plainAlertError,
  WATCH_OPTIONS,
  watchQuery,
  watchValue,
} from "@/lib/views/alerts/words";
import { dismissStarterDraft, useStarterDraft } from "../starter-drafts";
import { StepCta } from "../step-cta";
import { AgentDraftNote } from "./agent-draft-note";
import { ChoiceOption } from "./choice-option";

/** Where the new alert posts: the project's destinations, or the Slack channel of its agent's cards. */
export type AlertTarget =
  | { kind: "destinations"; ids: string[]; label: string }
  | { kind: "channel"; channelId: string; label: string };

/** The source of the alert under review: the person's words, the agent's draft, or a suggestion's id. */
const WORDS = "words";
const AGENT = "agent";

type Review = { source: string; name: string; condition: AlertCondition };

/**
 * The alert step done in place. The person says first, in words, what the alert watches; the
 * project agent's model drafts it (`draftAlertAction`). Under the field, the ready-made alerts
 * where the project's numbers make one (a base). Either one opens the same review: its name, what
 * it watches (a closed list of metrics), above or below a line over a window, and a preview. No
 * query shows, also in an error. With a project description, the step opens on the project
 * agent's draft (`useStarterDraft`), until the person picks another or starts over. Nothing is
 * added until "Add alert", with the alerts page's own actions; then the flow goes on. Without a model and without a suggestion, the review starts at
 * the error rate.
 */
export function AlertPicker({
  projectId,
  nextHref,
  starters,
  target,
  describe,
}: {
  projectId: string;
  nextHref: string;
  starters: readonly AlertStarter[];
  target: AlertTarget | null;
  /** Whether this deployment has the project agent's model to draft from words. */
  describe: boolean;
}) {
  const router = useRouter();
  const [canDescribe, setCanDescribe] = useState(describe);
  const [words, setWords] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(() =>
    !describe && starters.length === 0 ? ownReview() : null,
  );
  const [thresholdMissing, setThresholdMissing] = useState(false);
  const [adding, setAdding] = useState(false);
  const field = useId();
  // The newest ask: an older answer that comes back later is dropped.
  const asking = useRef(0);
  const agent = useStarterDraft(projectId, "alert");
  const agentDraft = agent?.status === "ready" ? agent.draft : undefined;
  // The agent's draft opens the review once, when the person has not chosen anything yet.
  useEffect(() => {
    if (agentDraft) setReview((current) => current ?? reviewOf(AGENT, agentDraft));
  }, [agentDraft]);
  // With no field and no suggestion, the review is the whole step.
  const shown = review ?? (!canDescribe && starters.length === 0 ? ownReview() : null);
  const threshold = shown ? conditionThreshold(shown.condition) : null;
  const name = shown?.name.trim() ?? "";

  async function draftFromWords() {
    if (!words.trim() || drafting) return;
    const ask = ++asking.current;
    setDrafting(true);
    setProblem(null);
    try {
      const result = await draftAlertAction(projectId, words);
      if (ask !== asking.current) return;
      if (result.status === "not_set_up") {
        setCanDescribe(false);
        return;
      }
      if (result.status !== "drafted") {
        setProblem(result.message);
        return;
      }
      setThresholdMissing(false);
      setReview(reviewOf(WORDS, result.draft));
    } catch {
      if (ask === asking.current) setProblem("Could not draft the alert. Try again.");
    } finally {
      if (ask === asking.current) setDrafting(false);
    }
  }

  async function add() {
    if (!shown) return;
    if (threshold === null || !name) {
      setThresholdMissing(true);
      return;
    }
    setAdding(true);
    let moved = false;
    try {
      const destinationIds = await destinationsFor(projectId, target);
      if (destinationIds === null) return;
      const { condition } = shown;
      const result = await changeAlertAction({
        projectId,
        action: "create",
        draft: {
          name,
          query: condition.query,
          operator: condition.operator,
          threshold,
          windowMinutes: condition.windowMinutes,
          destinationIds,
        },
      });
      if (!result.ok) {
        toast({
          title: "Couldn't add the alert",
          description: plainAlertError(result.error),
          tone: "danger",
        });
        return;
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
        <legend className="sr-only">Alert</legend>
        {canDescribe ? (
          <div className="flex flex-col gap-3">
            <label htmlFor={field} className="text-sm font-medium text-fg-muted">
              Describe the alert
            </label>
            <Textarea
              id={field}
              value={words}
              onChange={(event) => setWords(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey))
                  void draftFromWords();
              }}
              placeholder="Tell me when more than 5% of runs fail in an hour."
              maxLength={ALERT_WORDS_MAX}
              className="min-h-20"
            />
            <Button
              variant="secondary"
              className="self-start"
              loading={drafting}
              disabled={!words.trim()}
              onClick={draftFromWords}
            >
              <Sparkles aria-hidden className="size-4" />
              {review?.source === WORDS ? "Draft again" : "Draft alert"}
            </Button>
            {problem ? (
              <p role="status" className="text-xs text-fg-subtle">
                {problem}
              </p>
            ) : null}
          </div>
        ) : null}
        {(agent?.status === "pending" && !shown) || shown?.source === AGENT ? (
          <AgentDraftNote
            pending={agent?.status === "pending" && !shown}
            onDismiss={() => {
              dismissStarterDraft(projectId, "alert");
              setReview(null);
            }}
          />
        ) : null}
        {shown?.source === WORDS || shown?.source === AGENT ? (
          <AlertReview
            projectId={projectId}
            review={shown}
            onChange={setReview}
            thresholdMissing={thresholdMissing}
            preview={starters.length > 0}
          />
        ) : null}
        {starters.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-xs font-medium text-fg-subtle">
              {canDescribe ? "Or start from a suggestion" : "Start from a suggestion"}
            </p>
            {starters.map((item) => (
              <ChoiceOption
                key={item.id}
                group="alert"
                selected={shown?.source === item.id}
                onSelect={() => {
                  // A pending draft does not replace this choice when it comes back.
                  asking.current += 1;
                  setDrafting(false);
                  setProblem(null);
                  setThresholdMissing(false);
                  setReview(reviewOf(item.id, item.draft));
                }}
                value={item.id}
                name={item.name}
                detail={`${item.detail}. Now ${item.now}.`}
              />
            ))}
          </div>
        ) : null}
        {shown && shown.source !== WORDS && shown.source !== AGENT ? (
          <AlertReview
            projectId={projectId}
            review={shown}
            onChange={setReview}
            thresholdMissing={thresholdMissing}
            preview={starters.length > 0}
          />
        ) : null}
      </fieldset>
      {target ? <p className="text-xs text-fg-subtle">Ratel posts in {target.label}.</p> : null}
      <StepCta>
        <Button variant="primary" loading={adding} disabled={!shown} onClick={add}>
          Add alert
        </Button>
      </StepCta>
    </div>
  );
}

/** The alert before it is added: its name, what it watches and when it fires, all editable. */
function AlertReview({
  projectId,
  review,
  onChange,
  thresholdMissing,
  preview,
}: {
  projectId: string;
  review: Review;
  onChange: (next: Review) => void;
  thresholdMissing: boolean;
  /** The project's numbers make a base (`starters`): the last week is worth drawing. */
  preview: boolean;
}) {
  const watched = watchValue(review.condition.query) ?? WATCH_OPTIONS[0]?.value ?? "";
  return (
    <div className={cn("flex flex-col gap-4 rounded-xl p-4 ring-1 ring-line/60")}>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <Field
          label="Name"
          error={thresholdMissing && !review.name.trim() ? "Give the alert a name." : undefined}
          className="min-w-48 flex-1"
        >
          {(control) => (
            <Input
              {...control}
              autoComplete="off"
              data-1p-ignore
              data-lpignore="true"
              data-bwignore
              data-form-type="other"
              value={review.name}
              maxLength={80}
              onChange={(event) => onChange({ ...review, name: event.currentTarget.value })}
            />
          )}
        </Field>
        <Field label="Watch" className="w-52">
          {({ id }) => (
            <Select
              id={id}
              className="w-full"
              options={WATCH_OPTIONS}
              value={watched}
              onValueChange={(value) => {
                const query = watchQuery(value);
                if (!query) return;
                // A threshold in another unit is another threshold.
                onChange({
                  ...review,
                  condition: { ...review.condition, query, thresholdText: "" },
                });
              }}
            />
          )}
        </Field>
      </div>
      <AlertConditionRow
        projectId={projectId}
        value={review.condition}
        onChange={(condition) => onChange({ ...review, condition })}
        thresholdMissing={thresholdMissing}
        plainErrors
        // In the flow the fields say enough; the last week is drawn only where there is one.
        note={false}
        preview={preview}
      />
    </div>
  );
}

function reviewOf(source: string, draft: Omit<AlertDraft, "destinationIds">): Review {
  return { source, name: draft.name, condition: alertConditionStart(draft, null, 60) };
}

/** The review with no model and no suggestion: the error rate, above 5% over 1 hour. */
function ownReview(): Review {
  return reviewOf("own", { ...OWN_ALERT_START, name: "Error rate goes up" });
}

/** The destinations the alert posts to; the agent's channel is added as one first. Null: it failed. */
async function destinationsFor(
  projectId: string,
  target: AlertTarget | null,
): Promise<string[] | null> {
  if (!target) return [];
  if (target.kind === "destinations") return target.ids;
  const added = await changeDestinationAction({
    projectId,
    action: "add_channel",
    channelId: target.channelId,
  });
  if (!added.ok) {
    toast({ title: "Couldn't add the channel", description: added.error, tone: "danger" });
    return null;
  }
  return [added.destinationId];
}
