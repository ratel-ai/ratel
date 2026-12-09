"use client";

import { Button } from "@ratel/design-system/button";
import { Field, Textarea } from "@ratel/design-system/input";
import { Database, Play } from "lucide-react";
import Link from "next/link";
import { type ComponentType, useEffect, useMemo, useState } from "react";
import { usePropertyChoices } from "@/components/console/properties/PropertyChoicesProvider";
import { MAX_SQL_TEXT } from "@/lib/contracts/query";
import type { RqlKeyToIndex } from "@/lib/synthesis/rql/domain/editor";
import { type IndexNotice, indexNotice } from "@/lib/views/dashboards/properties";
import type { WidgetResult } from "@/lib/views/dashboards/types";
import type { RqlEditor as RqlEditorType } from "./RqlEditor";

type Editor = ComponentType<Parameters<typeof RqlEditorType>[0]>;

/**
 * The RQL text of a widget. The text runs when the person asks (Run, or ⌘Enter), not at each key.
 * A refusal of RQL shows its message and its fix under the editor. A text from outside (a change
 * of a dropdown of the form) replaces the draft. The editor with highlighting and completion loads
 * only where the field is shown; the plain text area stands in while it loads, and if it fails.
 * Under the editor, a note names the keys of the draft that must be indexed first, with the link
 * to the trace properties. When a refusal is about one of those keys, it keeps its message and
 * leaves the fix to the note.
 */
export function SqlFields({
  text,
  result,
  onRun,
  window = "The time range of the page is its window.",
}: {
  /** What the widget runs now. */
  text: string;
  /** What the query's window is, said under the editor. */
  window?: string;
  /** The last result read: a refusal is said under the editor. */
  result: WidgetResult | null;
  onRun: (text: string) => void;
}) {
  const [draft, setDraft] = useState(text);
  const editor = useRqlEditor();
  const [shown, setShown] = useState(text);
  if (text !== shown) {
    setShown(text);
    setDraft(text);
  }
  const changed = draft.trim() !== text.trim();
  const run = () => {
    if (draft.trim()) onRun(draft);
  };
  const refusal = result?.kind === "refused" && !changed ? result : null;
  const { projectId, choices } = usePropertyChoices();
  const [keysToIndex, setKeysToIndex] = useState<RqlKeyToIndex[]>([]);
  const notice = useMemo(
    () => indexNotice(projectId, choices, keysToIndex),
    [projectId, choices, keysToIndex],
  );
  const noticeFixes =
    refusal?.code === "property_not_indexed" &&
    refusal.property !== undefined &&
    notice?.keys.includes(refusal.property);

  return (
    <div className="flex flex-col gap-2">
      <Field
        label="RQL query"
        description={`RQL (Ratel Query Language): one SELECT over events, traces, scores, sessions, users and prompts. ${window}`}
        error={
          refusal ? (
            <>
              {refusal.message}
              {noticeFixes ? null : <span className="text-fg-muted"> Fix: {refusal.fix}</span>}
            </>
          ) : undefined
        }
      >
        {(control) =>
          editor.Editor ? (
            <>
              <editor.Editor
                value={draft}
                maxLength={MAX_SQL_TEXT}
                errorAt={refusal?.at && refusal.at.end <= draft.length ? refusal.at : null}
                onChange={setDraft}
                onRun={run}
                onKeysToIndex={setKeysToIndex}
                control={control}
              />
              {notice ? <IndexNoticeLine notice={notice} /> : null}
            </>
          ) : (
            <Textarea
              {...control}
              value={draft}
              maxLength={MAX_SQL_TEXT}
              spellCheck={false}
              autoComplete="off"
              rows={Math.min(14, Math.max(5, draft.split("\n").length + 1))}
              className="font-mono text-xs"
              onChange={(event) => setDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  run();
                }
              }}
            />
          )
        }
      </Field>
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={!changed || !draft.trim()} onClick={run}>
          <Play className="size-3.5" aria-hidden />
          Run
        </Button>
        <p className="text-xs text-fg-subtle">{changed ? "⌘Enter runs the query." : "Ran."}</p>
      </div>
    </div>
  );
}

/** The note of the keys to index: what they are, and the link that indexes them. */
function IndexNoticeLine({ notice }: { notice: IndexNotice }) {
  return (
    <p role="status" className="flex items-start gap-1.5 text-xs text-fg-muted">
      <Database className="mt-0.5 size-3 shrink-0 text-warning" aria-hidden />
      <span>
        {notice.message}{" "}
        <Link href={notice.link.href} className="font-medium text-fg underline hover:text-fg-muted">
          {notice.link.label}
        </Link>
      </span>
    </p>
  );
}

/** The RQL editor, imported on demand: null until it loads, and when it cannot. */
function useRqlEditor(): { Editor: Editor | null } {
  const [Editor, setEditor] = useState<Editor | null>(null);
  useEffect(() => {
    let live = true;
    import("./RqlEditor")
      .then((module) => {
        if (live) setEditor(() => module.RqlEditor);
      })
      // The text area stays: the field still works.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return { Editor };
}
