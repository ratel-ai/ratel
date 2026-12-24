export function scorersHref(projectId: string) {
  return `/project/${encodeURIComponent(projectId)}/scorers`;
}
/** One scorer's results over time. */
export function scorerHref(projectId: string, scorerId: string): string {
  return `${scorersHref(projectId)}/${encodeURIComponent(scorerId)}`;
}

export function traceHref(projectId: string, traceId: string): string {
  return `/project/${encodeURIComponent(projectId)}/traces/${encodeURIComponent(traceId)}`;
}
