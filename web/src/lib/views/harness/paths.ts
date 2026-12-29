/** The addresses of the Harness page. Pure, so a client component may import it. */

export function harnessHref(projectId: string): string {
  return `/project/${projectId}/improvement/harness`;
}

export function harnessRunHref(projectId: string, runId: string): string {
  return `${harnessHref(projectId)}/${runId}`;
}
