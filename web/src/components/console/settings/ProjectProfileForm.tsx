"use client";

import { Button } from "@ratel/design-system/button";
import { Field } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { toast } from "@ratel/design-system/toast";
import { useState, useTransition } from "react";
import { saveProjectProfileAction } from "@/app/(console)/project/[projectId]/settings/profile-actions";
import {
  CONTENT_KINDS,
  CONTENT_LABEL,
  CONTENT_MEANING,
  type ContentKind,
  type ProfileOverride,
  type ResolvedProfile,
  WATCH_KINDS,
  WATCH_LABEL,
  WATCH_MEANING,
  type WatchKind,
} from "@/lib/readings/trace-signals/project-profile";
import { detectedLine } from "@/lib/views/project-profile/copy";

/** The value of "Follow the detection" in the selects (an empty value reads as no choice in the Select). */
const FOLLOW = "follow";

function followLabel(label: string | null): string {
  return label ? `Follow the detection (${label})` : "Follow the detection";
}

/** Who we watch and what content exists, each set over the detection or left to it. */
export function ProjectProfileForm({
  projectId,
  profile,
  initial,
  canChange,
}: {
  projectId: string;
  profile: ResolvedProfile;
  initial: ProfileOverride;
  canChange: boolean;
}) {
  const [watch, setWatch] = useState<string>(initial.watch ?? FOLLOW);
  const [content, setContent] = useState<string>(initial.content ?? FOLLOW);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const detected = profile.detected;
  const watchOptions = [
    { value: FOLLOW, label: followLabel(detected ? WATCH_LABEL[detected.watch] : null) },
    ...WATCH_KINDS.map((kind) => ({ value: kind, label: WATCH_LABEL[kind] })),
  ];
  const contentOptions = [
    { value: FOLLOW, label: followLabel(detected ? CONTENT_LABEL[detected.content] : null) },
    ...CONTENT_KINDS.map((kind) => ({ value: kind, label: CONTENT_LABEL[kind] })),
  ];
  const chosenWatch = watch === FOLLOW ? null : watch;
  const chosenContent = content === FOLLOW ? null : content;
  const shownWatch = (chosenWatch || detected?.watch || profile.watch) as WatchKind;
  const shownContent = (chosenContent || detected?.content || profile.content) as ContentKind;
  return (
    <form
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const result = await saveProjectProfileAction(projectId, {
            watch: chosenWatch,
            content: chosenContent,
          });
          if (result.ok) toast({ title: "Project kind saved", tone: "success" });
          else setError(result.error);
        });
      }}
    >
      <p className="text-ui text-fg-muted">
        {detectedLine(profile)} Agent health, Traces and Session replay read the project as this
        kind: what to ask you to send, and what a missing message means.
      </p>
      <Field label="Who we watch" description={WATCH_MEANING[shownWatch]}>
        {(control) => (
          <Select
            id={control.id}
            options={watchOptions}
            value={watch}
            onValueChange={setWatch}
            disabled={!canChange || pending}
            className="w-full"
          />
        )}
      </Field>
      <Field label="What content exists" description={CONTENT_MEANING[shownContent]}>
        {(control) => (
          <Select
            id={control.id}
            options={contentOptions}
            value={content}
            onValueChange={setContent}
            disabled={!canChange || pending}
            className="w-full"
          />
        )}
      </Field>
      {error ? (
        <p role="alert" className="text-ui text-danger">
          {error}
        </p>
      ) : null}
      {canChange ? (
        <div>
          <Button type="submit" variant="secondary" loading={pending}>
            Save
          </Button>
        </div>
      ) : (
        <p className="text-ui text-fg-muted">Only organization admins can change it.</p>
      )}
    </form>
  );
}
