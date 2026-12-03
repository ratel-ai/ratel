"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Checkbox, Switch } from "@ratel/design-system/checkbox";
import { Textarea } from "@ratel/design-system/input";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import { SegmentedControl } from "@ratel/design-system/tabs";
import { toast } from "@ratel/design-system/toast";
import { useId, useMemo, useState, useTransition } from "react";
import { savePiiSettingsAction } from "@/app/(console)/project/[projectId]/settings/privacy/actions";
import { PII_PRESETS, piiTypeInfo } from "@/lib/ingest/pii/catalogue";
import { PRESET_LABELS } from "@/lib/ingest/pii/presets";
import type { PiiSettings } from "@/lib/ingest/pii/settings";
import {
  MASK_STYLE_OPTIONS,
  PII_FIELD_ONLY,
  PII_FREE_TEXT_NOTE,
  PII_INTRO,
  PII_NEW_DATA_NOTE,
  PII_NEW_DATA_TITLE,
  PII_PREVIEW_NOTE,
  PII_READ_ONLY,
  PII_SWITCH_LABEL,
  PRESET_NOTES,
  PREVIEW_SAMPLE,
  type PresetChoice,
  presetChoice,
  previewOf,
  sameSettings,
  typeGroups,
  withPreset,
  withType,
} from "@/lib/ingest/pii/settings-view";

const PANE = "min-h-64 w-full rounded-md border font-mono text-xs leading-5";

/**
 * Settings > Privacy: whether the project redacts, what it identifies, how a masked value looks,
 * and a preview that runs the rules of ingest on the page.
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
  const [saved, setSaved] = useState(initial);
  const [settings, setSettings] = useState(initial);
  const [text, setText] = useState(PREVIEW_SAMPLE);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const originalId = useId();

  const choice = presetChoice(settings);
  const groups = useMemo(() => typeGroups(settings), [settings]);
  const preview = useMemo(() => previewOf(text, settings), [text, settings]);
  const dirty = !sameSettings(settings, saved);
  const style = MASK_STYLE_OPTIONS.find((option) => option.value === settings.maskStyle);

  const presets: { value: PresetChoice; label: string; disabled?: boolean }[] = PII_PRESETS.map(
    (preset) => ({ value: preset, label: PRESET_LABELS[preset], disabled: !canChange }),
  );
  if (choice === "custom") presets.push({ value: "custom", label: "Custom", disabled: !canChange });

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

      <Section title="Preset" description="Start from a preset, then switch single types below.">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <SegmentedControl
            label="Preset"
            options={presets}
            value={choice}
            onValueChange={(next) => {
              if (next !== "custom") setSettings(withPreset(settings, next));
            }}
          />
          <p className="text-ui text-fg-muted" data-preset-note>
            {choice === "custom"
              ? `${PRESET_LABELS[settings.preset]}, with your own changes.`
              : PRESET_NOTES[choice]}
          </p>
        </div>
      </Section>

      <Section title="Masked data" description="How a value looks after it is masked.">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <SegmentedControl
            label="Mask style"
            options={MASK_STYLE_OPTIONS.map((option) => ({
              value: option.value,
              label: option.label,
              disabled: !canChange,
            }))}
            value={settings.maskStyle}
            onValueChange={(maskStyle) => setSettings({ ...settings, maskStyle })}
          />
          <p className="text-ui text-fg-muted">
            {style?.note} A secret or a key is always a label.
          </p>
        </div>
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
        <div className="flex min-h-6 flex-wrap items-center gap-1.5" data-preview-counts>
          {preview.counts.length === 0 ? (
            <p className="text-ui text-fg-muted">Nothing in this text is masked.</p>
          ) : (
            preview.counts.map(({ type, count }) => (
              <Badge key={type}>
                {piiTypeInfo(type).label} {count}
              </Badge>
            ))
          )}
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
