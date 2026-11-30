/** The Agent tab of a project, optionally on one thread. */
export function agentHref(projectId: string, threadId?: string): string {
  const base = `/project/${projectId}/agent`;
  return threadId ? `${base}?thread=${threadId}` : base;
}
