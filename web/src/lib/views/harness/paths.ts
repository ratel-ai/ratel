/** The addresses of the Harness page. Pure, so a client component may import it. */

export function harnessHref(projectId: string): string {
  return `/project/${projectId}/improvement/harness`;
}

export function harnessRunHref(projectId: string, runId: string): string {
  return `${harnessHref(projectId)}/${runId}`;
}

/** The page open on one part: `prompt` or `playbook`. */
export function harnessPartHref(projectId: string, part: string): string {
  return `${harnessHref(projectId)}/parts/${part}`;
}
