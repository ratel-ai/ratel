"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Checkbox, Switch } from "@ratel/design-system/checkbox";
import { Textarea } from "@ratel/design-system/input";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import { Tabs } from "@ratel/design-system/tabs";
import { toast } from "@ratel/design-system/toast";
import { useId, useMemo, useState, useTransition } from "react";
import { savePiiSettingsAction } from "@/app/(console)/project/[projectId]/settings/privacy/actions";
import { PII_PRESETS, type PiiType, piiTypeInfo } from "@/lib/ingest/pii/catalogue";
import { PRESET_LABELS } from "@/lib/ingest/pii/presets";
import type { PiiSettings } from "@/lib/ingest/pii/settings";
import {
  CUSTOM_NOTE,
  PAGE_TABS,
  type PageState,
  PII_FIELD_ONLY,
  PII_FREE_TEXT_NOTE,
  PII_INTRO,
  PII_NEW_DATA_NOTE,
  PII_NEW_DATA_TITLE,
  PII_PREVIEW_NOTE,
  PII_READ_ONLY,
  PII_SWITCH_LABEL,
  PRESET_NOTES,
  PRESET_TAB_NOTE,
  PREVIEW_SAMPLE,
  type PresetChoice,
  pageSettings,
  pageStateOf,
  previewOf,
  STRICT_NOTE,
  sameSettings,
  settingsOfPage,
  typeGroups,
  withPreset,
  withType,
} from "@/lib/ingest/pii/settings-view";

const PANE = "min-h-64 w-full rounded-md border font-mono text-xs leading-5";

/**
 * Settings > Privacy: whether the project redacts, what it identifies (a tab per preset, where the
 * types are fixed, and Custom, where the reader picks them), and a preview that runs the rules of
 * ingest on the page. A value is masked as the name of its type (`[EMAIL]`).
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
  const [state, setState] = useState<PageState>(() => pageStateOf(initial));
  const [text, setText] = useState(PREVIEW_SAMPLE);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const originalId = useId();

  const settings = settingsOfPage(state);
  const preview = useMemo(() => previewOf(text, settings), [text, settings]);
  const dirty = !sameSettings(settings, saved);

  const switchType = (type: PiiType, on: boolean) =>
    setState({ ...state, custom: withType(state.custom, type, on) });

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
          checked={state.enabled}
          disabled={!canChange}
          onCheckedChange={(enabled) => setState({ ...state, enabled })}
        />
        <Callout title={PII_NEW_DATA_TITLE} className="max-w-3xl">
          <p>{PII_NEW_DATA_NOTE}</p>
          <p>{PII_FREE_TEXT_NOTE}</p>
        </Callout>
      </Section>

      <Section
        title="What to identify"
        description="Pick a preset, or Custom to choose the types yourself. The open tab is what Save stores."
      >
        <div data-pii-tabs={state.tab}>
          <Tabs
            value={state.tab}
            onValueChange={(tab) => setState({ ...state, tab: tab as PresetChoice })}
            items={PAGE_TABS.map((tab) => ({
              value: tab.value,
              label: tab.label,
              content: (
                <TypeList
                  tab={tab.value}
                  state={state}
                  canChange={canChange}
                  onSwitch={switchType}
                  onStartFrom={(preset) =>
                    setState({ ...state, custom: withPreset(state.custom, preset) })
                  }
                />
              ),
            }))}
          />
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

/** One tab: a preset's fixed types, or Custom's, which the reader switches. */
function TypeList({
  tab,
  state,
  canChange,
  onSwitch,
  onStartFrom,
}: {
  tab: PresetChoice;
  state: PageState;
  canChange: boolean;
  onSwitch: (type: PiiType, on: boolean) => void;
  onStartFrom: (preset: (typeof PII_PRESETS)[number]) => void;
}) {
  const custom = tab === "custom";
  const groups = typeGroups(settingsOfPage(state, tab));
  const count = groups.flatMap((group) => group.types).filter((type) => type.checked).length;
  return (
    <div className="flex flex-col gap-5 pt-2" data-pii-tab={tab}>
      <div className="flex flex-col gap-2">
        <p className="text-ui text-fg">
          {custom ? CUSTOM_NOTE : PRESET_NOTES[tab]}{" "}
          <span className="text-fg-muted">
            {count} types{custom ? " chosen." : ". "}
            {custom ? null : PRESET_TAB_NOTE}
          </span>
        </p>
        {tab === "strict" ? <p className="text-ui text-fg-muted">{STRICT_NOTE}</p> : null}
        {custom && canChange ? (
          <div className="flex flex-wrap items-center gap-2" data-start-from>
            <span className="text-ui text-fg-muted">Start from</span>
            {PII_PRESETS.map((preset) => (
              <Button
                key={preset}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onStartFrom(preset)}
              >
                {PRESET_LABELS[preset]}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      {groups.map((group) => (
        <fieldset key={group.id} className="flex flex-col gap-1" data-pii-group={group.id}>
          <legend className="mb-1 text-ui font-medium text-fg-muted">{group.label}</legend>
          {group.types.map((type) => (
            <div
              key={type.id}
              data-pii-type={type.id}
              data-checked={type.checked ? "" : undefined}
              className="grid items-center gap-x-4 gap-y-0.5 py-0.5 md:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Checkbox
                  label={type.label}
                  checked={type.checked}
                  disabled={!custom || !canChange}
                  onCheckedChange={(on) => onSwitch(type.id, on)}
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
  );
}
