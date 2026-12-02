/**
 * Which organization a User Agent's run worked on (spec 12, D30). A User Agent works across
 * organizations, so each model call is billed to the organization of the last project a tool
 * call reached in the run. Before any did, the call goes to the home's organization, marked as a
 * guess.
 */
export class WorkedOrganization {
  private worked: { organizationId: string; projectId: string } | null = null;

  constructor(private readonly home: { organizationId: string }) {}

  /** A tool call reached a project of this organization. */
  note(organizationId: string, projectId: string): void {
    this.worked = { organizationId, projectId };
  }

  billing(): { organizationId: string; organizationGuess: boolean; projectId: string | null } {
    return this.worked
      ? { organizationId: this.worked.organizationId, organizationGuess: false, projectId: null }
      : { organizationId: this.home.organizationId, organizationGuess: true, projectId: null };
  }
}
