"use client";

import { Button } from "@ratel/design-system/button";
import { Switch } from "@ratel/design-system/checkbox";
import { Section } from "@ratel/design-system/section";
import { toast } from "@ratel/design-system/toast";
import { useState, useTransition } from "react";
import { savePiiSettingsAction } from "@/app/(console)/project/[projectId]/settings/privacy/actions";
import type { PiiSelection } from "@/lib/ingest/pii/presets";
import type { PiiSettings } from "@/lib/ingest/pii/settings";
import {
  type PageState,
  PII_LIMITS_NOTE,
  PII_READ_ONLY,
  PII_SWITCH_LABEL,
  pageSettings,
  pageStateOf,
  RULES_TITLE,
  resetTemplate,
  sameSettings,
  savePage,
  settingsOfPage,
  withGroup,
  withType,
} from "@/lib/ingest/pii/settings-view";
import { CategoryList } from "./PiiCategories";
import { CustomRules } from "./PiiCustomRules";
import { PreviewPane } from "./PiiPreview";

/**
 * Settings > Privacy: whether the project redacts and, once it does, what it identifies (one
 * template the reader switches), the project's own rules, and a preview that runs the rules of
 * ingest on the page. A value is masked as the name of its type and a code (`[EMAIL_3f9a1c]`).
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
          const done = await savePage(settings, saved, (it) =>
            savePiiSettingsAction(projectId, it),
          );
          setSaved(done.saved);
          setError(done.error);
          if (done.toast) toast({ title: done.toast, tone: "success" });
        });
      }}
    >
      <Section title="PII Redaction">
        <Switch
          label={PII_SWITCH_LABEL}
          checked={state.enabled}
          disabled={!canChange}
          onCheckedChange={(enabled) => setState({ ...state, enabled })}
        />
      </Section>

      {state.enabled ? (
        <div className="flex flex-col gap-8" data-pii-on>
          <Section title="What to identify">
            <ul className="flex max-w-3xl list-disc flex-col gap-1 pl-4 text-ui text-fg-muted">
              {PII_LIMITS_NOTE.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
            <CategoryList
              selection={state.selection}
              canChange={canChange}
              onSwitchGroup={(group, on) => change((it) => withGroup(it, group, on))}
              onSwitch={(type, on) => change((it) => withType(it, type, on))}
              onReset={() => change(resetTemplate)}
            />
          </Section>

          <Section title={RULES_TITLE}>
            <CustomRules
              rules={state.rules}
              selection={state.selection}
              canChange={canChange}
              onChange={(rules) => setState({ ...state, rules })}
            />
          </Section>

          <Section title="Preview">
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
