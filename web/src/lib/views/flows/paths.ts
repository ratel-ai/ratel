/** The Flows page (RAT-1787), with the open flow in the URL. */
export function flowsHref(projectId: string): string {
  return `/project/${projectId}/flows`;
}

/** The page with one flow open: its index among the common flows. */
export function flowHref(projectId: string, index: number): string {
  return index > 0 ? `${flowsHref(projectId)}?flow=${index}` : flowsHref(projectId);
}

/** The open flow from `?flow=`: a whole number below `count`, else the first. */
export function parseFlowIndex(value: unknown, count: number): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const n = typeof raw === "string" && /^\d{1,3}$/.test(raw) ? Number(raw) : 0;
  return n < count ? n : 0;
}
