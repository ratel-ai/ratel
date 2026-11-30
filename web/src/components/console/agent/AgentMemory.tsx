"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Field, Textarea } from "@ratel/design-system/input";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Select } from "@ratel/design-system/select";
import { TabNav } from "@ratel/design-system/tabs";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import {
  changeAgentMemoryAction,
  deleteAgentMemoryAction,
  saveAgentMemoryAction,
} from "@/app/(console)/project/[projectId]/agent/memory-actions";
import type { MemoryItemDto } from "@/lib/agents/memory/dto";
import { agentHref } from "@/lib/agents/paths";

const SCOPE_OPTIONS = [
  { value: "project", label: "The project (the whole team)" },
  { value: "user", label: "Only me" },
];

const SIGNAL_LABEL: Record<NonNullable<MemoryItemDto["signal"]>, string> = {
  reject: "Rejected",
  accept: "Accepted",
  skip: "Skipped",
};

/**
 * The Agent tab's Memory section (spec 7): what the agent remembers, with the source of each item.
 * The project's items are the whole team's; "Only you" holds the member's own items, which nobody
 * else sees. A member edits and deletes an item here; a change of a project item is audited.
 */
export function AgentMemoryView({
  projectId,
  projectName,
  sections,
  items: initialItems,
}: {
  projectId: string;
  projectName: string;
  sections: readonly { id: string; label: string; href: string; exact: boolean }[];
  items: MemoryItemDto[];
}) {
  const [items, setItems] = useState(initialItems);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const replace = (item: MemoryItemDto) =>
    setItems((current) =>
      current.some((i) => i.id === item.id)
        ? current.map((i) => (i.id === item.id ? item : i))
        : [item, ...current],
    );

  const add = async (scope: "project" | "user", content: string): Promise<string | null> => {
    const saved = await saveAgentMemoryAction({ projectId, scope, content });
    if (!saved.ok) return saved.error;
    replace(saved.item);
    setAdding(false);
    return null;
  };

  const change = async (item: MemoryItemDto, content: string): Promise<string | null> => {
    const changed = await changeAgentMemoryAction({ projectId, itemId: item.id, content });
    if (!changed.ok) return changed.error;
    replace(changed.item);
    return null;
  };

  const remove = async (item: MemoryItemDto): Promise<void> => {
    setError(null);
    const deleted = await deleteAgentMemoryAction({ projectId, itemId: item.id });
    if (!deleted.ok) return setError(deleted.error);
    setItems((current) => current.filter((i) => i.id !== item.id));
  };

  const project = items.filter((item) => item.scope === "project");
  const own = items.filter((item) => item.scope === "user");

  return (
    <Page>
      <PageHeader
        title="Agent"
        description={`What the ${projectName} project's agent remembers: facts, and the team's feedback on its cards. Each run gets the items that matter to its work.`}
        tabs={<TabNav label="Agent sections" tabs={sections} />}
        actions={
          <Button onClick={() => setAdding(true)} disabled={adding}>
            New item
          </Button>
        }
      />
      <PageBody>
        <div className="flex flex-col gap-6">
          {error ? (
            <p role="alert" className="text-ui text-danger">
              {error}
            </p>
          ) : null}
          {adding ? <NewItemForm onSave={add} onCancel={() => setAdding(false)} /> : null}
          <MemoryList
            title="Project"
            empty="Nothing yet. When a member rejects a card with feedback, the agent keeps it here."
            projectId={projectId}
            items={project}
            onChange={change}
            onRemove={(item) => void remove(item)}
          />
          <MemoryList
            title="Only you"
            empty="Nothing yet. Items you keep for yourself show here, and only you see them."
            projectId={projectId}
            items={own}
            onChange={change}
            onRemove={(item) => void remove(item)}
          />
        </div>
      </PageBody>
    </Page>
  );
}

function MemoryList({
  title,
  empty,
  projectId,
  items,
  onChange,
  onRemove,
}: {
  title: string;
  empty: string;
  projectId: string;
  items: MemoryItemDto[];
  onChange(item: MemoryItemDto, content: string): Promise<string | null>;
  onRemove(item: MemoryItemDto): void;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <h2 className="text-base font-semibold text-fg">{title}</h2>
      {items.length === 0 ? (
        <p className="text-ui text-fg-muted">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {items.map((item) => (
            <MemoryRow
              key={item.id}
              projectId={projectId}
              item={item}
              onChange={(content) => onChange(item, content)}
              onRemove={() => onRemove(item)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function MemoryRow({
  projectId,
  item,
  onChange,
  onRemove,
}: {
  projectId: string;
  item: MemoryItemDto;
  onChange(content: string): Promise<string | null>;
  onRemove(): void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.content);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const failed = await onChange(draft);
    if (failed) return setError(failed);
    setError(null);
    setEditing(false);
  };

  return (
    <li className="flex flex-col gap-2 rounded-lg border border-line p-4">
      {editing ? (
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-2">
          <Field label="Content">
            {(control) => (
              <Textarea
                {...control}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                rows={3}
              />
            )}
          </Field>
          {error ? (
            <p role="alert" className="text-ui text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button type="submit">Save</Button>
            <Button
              variant="ghost"
              type="button"
              onClick={() => {
                setDraft(item.content);
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="min-w-0 flex-1 whitespace-pre-wrap text-ui text-fg">{item.content}</p>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
              Edit
            </Button>
            <Button variant="ghost" size="sm" onClick={onRemove}>
              Delete
            </Button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-subtle">
        <Badge tone={item.kind === "feedback" ? "accent" : "neutral"}>
          {item.signal ? SIGNAL_LABEL[item.signal] : item.kind === "feedback" ? "Feedback" : "Fact"}
        </Badge>
        <Source projectId={projectId} item={item} />
        <span>· confidence {item.confidence.toFixed(1)}</span>
        <span>· by {item.authorName ?? item.authorId}</span>
        <span>· {new Date(item.createdAt).toLocaleDateString()}</span>
        {item.expiresAt ? (
          <span>· counts until {new Date(item.expiresAt).toLocaleDateString()}</span>
        ) : null}
      </div>
    </li>
  );
}

/** Where an item came from: a thread (linked), a card, or a member. */
function Source({ projectId, item }: { projectId: string; item: MemoryItemDto }) {
  if (item.source === "thread" && item.sourceId) {
    return (
      <Link href={agentHref(projectId, item.sourceId)} className="underline">
        From a thread
      </Link>
    );
  }
  if (item.source === "card") return <span>From a card</span>;
  return <span>Written by a member</span>;
}

function NewItemForm({
  onSave,
  onCancel,
}: {
  onSave(scope: "project" | "user", content: string): Promise<string | null>;
  onCancel(): void;
}) {
  const [scope, setScope] = useState<"project" | "user">("project");
  const [content, setContent] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(await onSave(scope, content));
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-3 rounded-lg border border-line p-4"
      aria-label="New memory item"
    >
      <Field label="For">
        {(control) => (
          <Select
            {...control}
            aria-label="For"
            options={SCOPE_OPTIONS}
            value={scope}
            onValueChange={(value) => setScope(value === "user" ? "user" : "project")}
          />
        )}
      </Field>
      <Field label="What the agent should remember">
        {(control) => (
          <Textarea
            {...control}
            value={content}
            onChange={(event) => setContent(event.target.value)}
            rows={3}
            placeholder="Refund answers are scored by the refunds scorer. Do not propose another one."
          />
        )}
      </Field>
      {error ? (
        <p role="alert" className="text-ui text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit">Save</Button>
        <Button variant="ghost" type="button" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
