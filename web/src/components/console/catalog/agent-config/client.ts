import type { AgentConfigKind } from "@/lib/catalog/agent-config/domain";

/**
 * The Prompts and Models pages' writes: thin typed calls to the session routes
 * (`/api/projects/[projectId]/prompts|models/**`). Each returns a discriminated result, so a page
 * shows the server's own words for a refusal.
 */

export type WriteResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      status: number;
      error: string;
      message: string;
      issues?: { path: string; message: string }[];
    };

const BASE: Record<AgentConfigKind, string> = { prompt: "prompts", model: "models" };

function itemsUrl(kind: AgentConfigKind, projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/${BASE[kind]}`;
}

async function send<T>(url: string, method: string, body: unknown): Promise<WriteResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
  } catch {
    return { ok: false, status: 0, error: "network", message: "The network failed. Try again." };
  }
  const json = (await res.json().catch(() => null)) as
    | (Record<string, unknown> & { error?: string; message?: string })
    | null;
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: typeof json?.error === "string" ? json.error : "failed",
      message:
        typeof json?.message === "string" ? json.message : "Something went wrong. Try again.",
      ...(Array.isArray(json?.issues)
        ? { issues: json.issues as { path: string; message: string }[] }
        : {}),
    };
  }
  return { ok: true, data: json as T };
}

export function createItem<T>(
  kind: AgentConfigKind,
  projectId: string,
  body: unknown,
): Promise<WriteResult<T>> {
  return send<T>(itemsUrl(kind, projectId), "POST", body);
}

export function editItem<T>(
  kind: AgentConfigKind,
  projectId: string,
  id: string,
  body: unknown,
): Promise<WriteResult<T>> {
  return send<T>(`${itemsUrl(kind, projectId)}/${encodeURIComponent(id)}`, "PATCH", body);
}

export function moveItem<T>(
  kind: AgentConfigKind,
  projectId: string,
  id: string,
  transition: "publish" | "archive",
  expectedVersion: number,
): Promise<WriteResult<T>> {
  return send<T>(`${itemsUrl(kind, projectId)}/${encodeURIComponent(id)}/${transition}`, "POST", {
    expectedVersion,
  });
}
