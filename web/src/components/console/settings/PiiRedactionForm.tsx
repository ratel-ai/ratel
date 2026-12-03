"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Checkbox, Switch } from "@ratel/design-system/checkbox";
import { Textarea } from "@ratel/design-system/input";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { useId, useMemo, useState, useTransition } from "react";
import { savePiiSettingsAction } from "@/app/(console)/project/[projectId]/settings/privacy/actions";
import { piiTypeInfo } from "@/lib/ingest/pii/catalogue";
import type { PiiSettings } from "@/lib/ingest/pii/settings";
import {
  PII_FIELD_ONLY,
  PII_FREE_TEXT_NOTE,
  PII_INTRO,
  PII_NEW_DATA_NOTE,
  PII_NEW_DATA_TITLE,
  PII_PREVIEW_NOTE,
  PII_READ_ONLY,
  PII_SWITCH_LABEL,
  PREVIEW_SAMPLE,
  pageSettings,
  presetChoice,
  presetSummaries,
  previewOf,
  STRICT_NOTE,
  sameSettings,
  typeGroups,
  withPreset,
  withType,
} from "@/lib/ingest/pii/settings-view";

const PANE = "min-h-64 w-full rounded-md border font-mono text-xs leading-5";
const PRESETS = presetSummaries();

/**
 * Settings > Privacy: whether the project redacts, the preset and what each one holds, the
 * single types, and a preview that runs the rules of ingest on the page. A value is masked as
 * the name of its type (`[EMAIL]`).
 */
export function PiiRedactionForm({
  projectId,
  initial,
  canChange,
}: {
  projectId: string;
  initial: PiiSettings;
  canChange: boolean;
}) {
  const [saved, setSaved] = useState(() => pageSettings(initial));
  const [settings, setSettings] = useState(() => pageSettings(initial));
  const [text, setText] = useState(PREVIEW_SAMPLE);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const originalId = useId();
  const presetName = useId();

  const custom = presetChoice(settings) === "custom";
  const groups = useMemo(() => typeGroups(settings), [settings]);
  const preview = useMemo(() => previewOf(text, settings), [text, settings]);
  const dirty = !sameSettings(settings, saved);

  return (
    <form
      className="flex flex-col gap-8"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const result = await savePiiSettingsAction(projectId, settings);
          if (result.ok) {
            setSaved(settings);
            toast({
              title: settings.enabled ? "PII Redaction is on" : "PII Redaction saved",
              tone: "success",
            });
          } else setError(result.error);
        });
      }}
    >
      <Section title="PII Redaction" description={PII_INTRO}>
        <Switch
          label={PII_SWITCH_LABEL}
          checked={settings.enabled}
          disabled={!canChange}
          onCheckedChange={(enabled) => setSettings({ ...settings, enabled })}
        />
        <Callout title={PII_NEW_DATA_TITLE} className="max-w-3xl">
          <p>{PII_NEW_DATA_NOTE}</p>
          <p>{PII_FREE_TEXT_NOTE}</p>
        </Callout>
      </Section>

      <Section
        title="Preset"
        description="Each preset holds the one before it. Pick one, then switch single types below if you need to."
      >
        <fieldset className="grid gap-3 lg:grid-cols-3" data-presets>
          <legend className="sr-only">Preset</legend>
          {PRESETS.map((summary) => {
            const selected = settings.preset === summary.preset;
            return (
              <label
                key={summary.preset}
                data-preset={summary.preset}
                className={`flex cursor-pointer flex-col gap-3 rounded-lg border p-4 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus has-[:disabled]:cursor-default ${
                  selected
                    ? "border-accent bg-accent-subtle/40"
                    : "border-line hover:border-line-active"
                }`}
              >
                <span className="flex items-center gap-2">
                  <input
                    type="radio"
                    name={presetName}
                    value={summary.preset}
                    checked={selected}
                    disabled={!canChange}
                    onChange={() => setSettings(withPreset(settings, summary.preset))}
                    className="size-4 accent-accent-mark"
                  />
                  <span className="text-sm font-semibold text-fg">{summary.label}</span>
                  {selected && custom ? <Badge tone="accent">With your changes</Badge> : null}
                </span>
                <span className="text-ui text-fg-muted">{summary.note}</span>
                <span className="flex flex-col gap-2 text-ui">
                  {summary.adds ? (
                    <span className="text-fg-muted">Everything in {summary.adds}, and:</span>
                  ) : null}
                  {summary.groups.map((group) => (
                    <span key={group.label} className="flex flex-col gap-0.5">
                      <span className="font-medium text-fg">{group.label}</span>
                      <span className="text-fg-muted">{group.items.join(", ")}</span>
                    </span>
                  ))}
                  {summary.preset === "strict" ? (
                    <span className="text-fg-muted">{STRICT_NOTE}</span>
                  ) : null}
                </span>
              </label>
            );
          })}
        </fieldset>
      </Section>

      <Section title="Preview" description={PII_PREVIEW_NOTE}>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={originalId} className="text-ui font-medium text-fg-muted">
              Original text
            </label>
            <Textarea
              id={originalId}
              className={`${PANE} resize-y`}
              value={text}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setText(event.currentTarget.value)}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="text-ui font-medium text-fg-muted">Masked text</span>
            <pre
              data-masked-text
              aria-live="polite"
              className={`${PANE} overflow-auto whitespace-pre-wrap break-words border-line bg-raised px-2.5 py-2 text-fg`}
            >
              {preview.parts.map((part, index) =>
                part.type ? (
                  <mark
                    // biome-ignore lint/suspicious/noArrayIndexKey: the parts are the text in order, and have no id.
                    key={index}
                    title={piiTypeInfo(part.type).label}
                    className="rounded-sm bg-accent-subtle px-0.5 text-accent-mark"
                  >
                    {part.text}
                  </mark>
                ) : (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the parts are the text in order, and have no id.
                  <span key={index}>{part.text}</span>
                ),
              )}
            </pre>
          </div>
        </div>
      </Section>

      <Section
        title="What to identify"
        description="Each type with an example: the original, then how it is stored."
      >
        <div className="flex flex-col gap-6">
          {groups.map((group) => (
            <fieldset key={group.id} className="flex flex-col gap-1" data-pii-group={group.id}>
              <legend className="mb-1 text-ui font-medium text-fg-muted">{group.label}</legend>
              {group.types.map((type) => (
                <div
                  key={type.id}
                  data-pii-type={type.id}
                  className="grid items-center gap-x-4 gap-y-0.5 py-0.5 md:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Checkbox
                      label={type.label}
                      checked={type.checked}
                      disabled={!canChange}
                      onCheckedChange={(on) => setSettings(withType(settings, type.id, on))}
                    />
                    {type.fieldOnly ? <Badge>{PII_FIELD_ONLY}</Badge> : null}
                  </div>
                  <p className="min-w-0 truncate font-mono text-xs text-fg-muted max-md:pl-6">
                    <span>{type.original}</span>
                    <span aria-hidden className="px-1.5 text-fg-faint">
                      →
                    </span>
                    <span className="sr-only"> is stored as </span>
                    <span className="text-fg">{type.masked}</span>
                  </p>
                </div>
              ))}
            </fieldset>
          ))}
        </div>
      </Section>

      {error ? (
        <p role="alert" className="text-ui text-danger">
          {error}
        </p>
      ) : null}
      {canChange ? (
        <div className="sticky bottom-0 -mx-1 flex items-center gap-3 border-t border-line bg-app px-1 py-3">
          <Button type="submit" variant="primary" loading={pending} disabled={!dirty}>
            Save
          </Button>
          {dirty ? (
            <p className="text-ui text-fg-muted">You have changes that are not saved.</p>
          ) : null}
        </div>
      ) : (
        <p className="text-ui text-fg-muted">{PII_READ_ONLY}</p>
      )}
    </form>
  );
}
