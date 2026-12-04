"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button, IconButton } from "@ratel/design-system/button";
import { Checkbox, Switch } from "@ratel/design-system/checkbox";
import { Dialog, DialogContent } from "@ratel/design-system/dialog";
import { Field, Input, Textarea } from "@ratel/design-system/input";
import { Section } from "@ratel/design-system/section";
import { Select } from "@ratel/design-system/select";
import { Callout } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { usePrefersReducedMotion } from "@ratel/design-system/use-prefers-reduced-motion";
import { Info } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { savePiiSettingsAction } from "@/app/(console)/project/[projectId]/settings/privacy/actions";
import type { PiiGroup, PiiType } from "@/lib/ingest/pii/catalogue";
import { CUSTOM_LIMITS, type PiiCustomRule } from "@/lib/ingest/pii/custom-rules";
import type { PiiSelection } from "@/lib/ingest/pii/presets";
import type { PiiSettings } from "@/lib/ingest/pii/settings";
import {
  draftOf,
  emojiOf,
  labelOf,
  markTitle,
  NEW_RULE,
  type PageState,
  PII_FREE_TEXT_NOTE,
  PII_INTRO,
  PII_NEW_DATA_NOTE,
  PII_NEW_DATA_TITLE,
  PII_PREVIEW_NOTE,
  PII_READ_ONLY,
  PII_SWITCH_LABEL,
  PREVIEW_SAMPLE,
  pageSettings,
  pageStateOf,
  previewOf,
  RULE_KINDS,
  RULES_EMPTY,
  RULES_INTRO,
  RULES_LIMIT_NOTE,
  RULES_TITLE,
  type RuleDraft,
  resetTemplate,
  ruleSummary,
  rulesJson,
  rulesOfJson,
  sameSettings,
  settingsOfPage,
  TEMPLATE_NOTE,
  type TypeGroup,
  typeGroups,
  withGroup,
  withoutRule,
  withRule,
  withType,
} from "@/lib/ingest/pii/settings-view";

const PANE = "min-h-64 w-full rounded-md border font-mono text-xs leading-6";
/** How long a masked value shows one side before it turns to the other. */
const BLINK_MS = 1200;

/**
 * Settings > Privacy: whether the project redacts and, once it does, what it identifies (one
 * template the reader switches), the project's own rules, and a preview that runs the rules of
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
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const settings = settingsOfPage(state);
  const dirty = !sameSettings(settings, saved);
  const change = (next: (selection: PiiSelection) => PiiSelection) =>
    setState({ ...state, selection: next(state.selection) });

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
              title: settings.enabled ? "PII Redaction is on" : "PII Redaction is off",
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
        {state.enabled ? (
          <Callout title={PII_NEW_DATA_TITLE} className="max-w-3xl">
            <p>{PII_NEW_DATA_NOTE}</p>
            <p>{PII_FREE_TEXT_NOTE}</p>
          </Callout>
        ) : null}
      </Section>

      {state.enabled ? (
        <div className="flex flex-col gap-8" data-pii-on>
          <Section title="What to identify" description={TEMPLATE_NOTE}>
            <CategoryList
              selection={state.selection}
              canChange={canChange}
              onSwitchGroup={(group, on) => change((it) => withGroup(it, group, on))}
              onSwitch={(type, on) => change((it) => withType(it, type, on))}
              onReset={() => change(resetTemplate)}
            />
          </Section>

          <Section title={RULES_TITLE} description={RULES_INTRO}>
            <CustomRules
              rules={state.rules}
              canChange={canChange}
              onChange={(rules) => setState({ ...state, rules })}
            />
          </Section>

          <Section title="Preview" description={PII_PREVIEW_NOTE}>
            <PreviewPane settings={settings} />
          </Section>
        </div>
      ) : null}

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

/**
 * One text, as it will be stored: each masked value is marked in orange with the emoji of its
 * type, and blinks between the reader's text and its mask. "Edit text" turns the same box into a
 * text field. A reader who asked for less motion sees the masks, with the original in the tooltip.
 */
export function PreviewPane({
  settings,
  initialText = PREVIEW_SAMPLE,
}: {
  settings: PiiSettings;
  initialText?: string;
}) {
  const [text, setText] = useState(initialText);
  const [editing, setEditing] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const reduced = usePrefersReducedMotion();
  const parts = previewOf(text, settings);

  useEffect(() => {
    if (reduced || editing) {
      setShowOriginal(false);
      return;
    }
    const timer = setInterval(() => setShowOriginal((shown) => !shown), BLINK_MS);
    return () => clearInterval(timer);
  }, [reduced, editing]);

  return (
    <div
      className="flex max-w-5xl flex-col gap-2"
      data-pii-preview={editing ? "editing" : "showing"}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-ui text-fg-muted">
          {editing
            ? "Type or paste text, then show the masking."
            : "Masked values blink between your text and what is stored."}
        </span>
        <Button type="button" size="sm" variant="outline" onClick={() => setEditing(!editing)}>
          {editing ? "Show masking" : "Edit text"}
        </Button>
      </div>
      {editing ? (
        <Textarea
          aria-label="Preview text"
          className={`${PANE} resize-y`}
          value={text}
          spellCheck={false}
          autoComplete="off"
          autoFocus
          onChange={(event) => setText(event.currentTarget.value)}
        />
      ) : (
        <pre
          data-preview-text
          className={`${PANE} overflow-auto whitespace-pre-wrap break-words border-line bg-raised px-2.5 py-2 text-fg`}
        >
          {parts.map((part, index) =>
            part.type ? (
              <mark
                // biome-ignore lint/suspicious/noArrayIndexKey: the parts are the text in order, and have no id.
                key={index}
                data-pii-mark={part.type}
                data-showing={showOriginal ? "original" : "masked"}
                title={
                  reduced
                    ? `${markTitle(part)}: ${part.original ?? ""} is stored as ${part.text}`
                    : `${markTitle(part)}: stored as ${part.text}`
                }
                className="rounded-sm bg-accent-subtle px-0.5 text-accent-mark ring-1 ring-accent/30 transition-colors"
              >
                <span aria-hidden>{emojiOf(part.type)} </span>
                <span aria-hidden>{showOriginal ? (part.original ?? part.text) : part.text}</span>
                <span className="sr-only">{part.text}</span>
              </mark>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: the parts are the text in order, and have no id.
              <span key={index}>{part.text}</span>
            ),
          )}
        </pre>
      )}
    </div>
  );
}

/**
 * The template: a row per category, with one box for the whole category and an info button. The
 * info button opens the category's types with their examples, where single types switch.
 */
function CategoryList({
  selection,
  canChange,
  onSwitchGroup,
  onSwitch,
  onReset,
}: {
  selection: PiiSelection;
  canChange: boolean;
  onSwitchGroup: (group: PiiGroup, on: boolean) => void;
  onSwitch: (type: PiiType, on: boolean) => void;
  onReset: () => void;
}) {
  const [open, setOpen] = useState<PiiGroup | null>(null);
  const changed = Object.keys(selection.overrides).length > 0;
  const groups = typeGroups(selection);
  const all = groups.flatMap((group) => group.types);
  const count = all.filter((type) => type.checked).length;
  const opened = groups.find((group) => group.id === open);
  return (
    <div className="flex flex-col gap-3" data-pii-template>
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-ui text-fg-muted">
          {count} of {all.length} types on.
        </p>
        {canChange && changed ? (
          <div data-reset>
            <Button type="button" size="sm" variant="outline" onClick={onReset}>
              Reset to template
            </Button>
          </div>
        ) : null}
      </div>
      <div className="flex max-w-3xl flex-col divide-y divide-line rounded-md border border-line">
        {groups.map((group) => {
          const on = group.types.filter((type) => type.checked).length;
          return (
            <div
              key={group.id}
              data-pii-group={group.id}
              data-chosen={group.chosen}
              className="grid items-center gap-x-4 gap-y-0.5 px-3 py-2 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)_auto]"
            >
              <Checkbox
                label={`${group.emoji} ${group.label}`}
                checked={group.chosen === "all"}
                indeterminate={group.chosen === "some"}
                disabled={!canChange}
                onCheckedChange={() => onSwitchGroup(group.id, group.chosen !== "all")}
              />
              <p className="min-w-0 text-ui text-fg-muted max-md:pl-6">
                {group.note}{" "}
                <span className="text-fg-subtle">
                  {on} of {group.types.length} types.
                </span>
              </p>
              <IconButton
                type="button"
                size="icon-sm"
                label={`What ${group.label} covers`}
                icon={<Info className="size-4" aria-hidden />}
                onClick={() => setOpen(group.id)}
              />
            </div>
          );
        })}
      </div>
      <Dialog open={opened !== undefined} onOpenChange={(next) => (next ? null : setOpen(null))}>
        {opened ? (
          <DialogContent
            title={opened.label}
            description={canChange ? `${opened.note} Switch single types on or off.` : opened.note}
            className="w-[min(44rem,calc(100vw-2rem))]"
            footer={
              <Button type="button" variant="primary" onClick={() => setOpen(null)}>
                Done
              </Button>
            }
          >
            <CategoryTypes group={opened} switchable={canChange} onSwitch={onSwitch} />
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

/** The types of one category, each with its example before and after: the info dialog's body. */
export function CategoryTypes({
  group,
  switchable,
  onSwitch,
}: {
  group: TypeGroup;
  switchable: boolean;
  onSwitch: (type: PiiType, on: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-1" data-pii-category={group.id}>
      {group.types.map((type) => (
        <div
          key={type.id}
          data-pii-type={type.id}
          data-checked={type.checked ? "" : undefined}
          className="flex flex-col gap-0.5 py-1"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Checkbox
              label={`${type.emoji} ${type.label}`}
              checked={type.checked}
              disabled={!switchable}
              onCheckedChange={(on) => onSwitch(type.id, on)}
            />
            {type.badge ? <Badge>{type.badge}</Badge> : null}
          </div>
          <p className="min-w-0 truncate pl-6 font-mono text-xs text-fg-muted">
            <span>{type.original}</span>
            <span aria-hidden className="px-1.5 text-fg-faint">
              →
            </span>
            <span className="sr-only"> is stored as </span>
            <span className="text-fg">{type.masked}</span>
          </p>
        </div>
      ))}
    </div>
  );
}

/**
 * The project's own rules: a row each, an editor in a dialog, and the whole list as JSON to copy
 * or paste. A change here is kept by the page's Save, like a switch.
 */
export function CustomRules({
  rules,
  canChange,
  onChange,
}: {
  rules: readonly PiiCustomRule[];
  canChange: boolean;
  onChange: (rules: PiiCustomRule[]) => void;
}) {
  const [editing, setEditing] = useState<{ index: number | null; draft: RuleDraft } | null>(null);
  const [json, setJson] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const full = rules.length >= CUSTOM_LIMITS.rules;
  const kind = RULE_KINDS.find((item) => item.value === editing?.draft.kind) ?? RULE_KINDS[0];
  const draft = (next: Partial<RuleDraft>) =>
    editing && setEditing({ ...editing, draft: { ...editing.draft, ...next } });
  const close = () => {
    setEditing(null);
    setJson(null);
    setError(null);
  };

  return (
    <div className="flex max-w-3xl flex-col gap-3" data-pii-rules={rules.length}>
      {rules.length === 0 ? (
        <p className="text-ui text-fg-muted">{RULES_EMPTY}</p>
      ) : (
        <div className="flex flex-col divide-y divide-line rounded-md border border-line">
          {rules.map((rule, index) => {
            const line = ruleSummary(rule);
            return (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: a rule has no id; its place is its key.
                key={index}
                data-pii-rule={rule.kind}
                className="grid items-center gap-x-4 gap-y-0.5 px-3 py-2 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)_auto]"
              >
                <span className="truncate font-mono text-xs text-fg">{line.title}</span>
                <span className="min-w-0 truncate text-ui text-fg-muted">{line.detail}</span>
                {canChange ? (
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setEditing({ index, draft: draftOf(rule) })}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => onChange(withoutRule(rules, index))}
                    >
                      Remove
                    </Button>
                  </div>
                ) : (
                  <span />
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {canChange ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={full}
            onClick={() => setEditing({ index: null, draft: NEW_RULE })}
          >
            Add rule
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="outline" onClick={() => setJson(rulesJson(rules))}>
          {canChange ? "Edit as JSON" : "View as JSON"}
        </Button>
      </div>
      <p className="text-xs text-fg-subtle">{RULES_LIMIT_NOTE}</p>

      <Dialog open={editing !== null} onOpenChange={(next) => (next ? null : close())}>
        {editing ? (
          <DialogContent
            title={editing.index === null ? "Add a rule" : "Edit the rule"}
            description="Save on the page stores it. Data received from then on is masked by it."
            className="w-[min(36rem,calc(100vw-2rem))]"
            footer={
              <>
                <Button type="button" variant="ghost" onClick={close}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => {
                    const next = withRule(rules, editing.index, editing.draft);
                    if (!next.ok) return setError(next.error);
                    onChange(next.rules);
                    close();
                  }}
                >
                  {editing.index === null ? "Add" : "Apply"}
                </Button>
              </>
            }
          >
            <div className="flex flex-col gap-4" data-pii-rule-editor>
              <Field label="Kind" description={kind.note}>
                {(control) => (
                  <Select
                    {...control}
                    options={RULE_KINDS.map(({ value, label }) => ({ value, label }))}
                    value={editing.draft.kind}
                    onValueChange={(value) => draft({ kind: value as RuleDraft["kind"] })}
                  />
                )}
              </Field>
              {editing.draft.kind === "allow" ? null : (
                <Field
                  label="Label"
                  description={`What the value becomes: [${labelOf(editing.draft.label) || "LABEL"}]. Letters, digits and _.`}
                >
                  {(control) => (
                    <Input
                      {...control}
                      value={editing.draft.label}
                      maxLength={CUSTOM_LIMITS.labelChars + 8}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="POLICY_NUMBER"
                      onChange={(event) => draft({ label: event.currentTarget.value })}
                    />
                  )}
                </Field>
              )}
              <Field label="Values" description="One per line." error={error}>
                {(control) => (
                  <Textarea
                    {...control}
                    className="min-h-32 font-mono text-xs"
                    value={editing.draft.values}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={
                      editing.draft.kind === "fields"
                        ? "policy_number\n*_policy_id"
                        : editing.draft.kind === "terms"
                          ? "Project Falcon"
                          : "support@example.com"
                    }
                    onChange={(event) => draft({ values: event.currentTarget.value })}
                  />
                )}
              </Field>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>

      <Dialog open={json !== null} onOpenChange={(next) => (next ? null : close())}>
        {json !== null ? (
          <DialogContent
            title="Your rules as JSON"
            description={
              canChange
                ? "Copy them to another project, or paste a list here. Save on the page stores it."
                : "Copy them to another project."
            }
            className="w-[min(40rem,calc(100vw-2rem))]"
            footer={
              canChange ? (
                <>
                  <Button type="button" variant="ghost" onClick={close}>
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() => {
                      const next = rulesOfJson(json);
                      if (!next.ok) return setError(next.error);
                      onChange(next.rules);
                      close();
                    }}
                  >
                    Apply
                  </Button>
                </>
              ) : (
                <Button type="button" variant="primary" onClick={close}>
                  Done
                </Button>
              )
            }
          >
            <Field label="Rules" error={error}>
              {(control) => (
                <Textarea
                  {...control}
                  className="min-h-64 font-mono text-xs"
                  value={json}
                  readOnly={!canChange}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setJson(event.currentTarget.value)}
                />
              )}
            </Field>
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}
