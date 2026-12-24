"use client";

import { Button } from "@ratel/design-system/button";
import { ExternalLink } from "lucide-react";
import { useId, useState } from "react";
import { manifestFormAction } from "@/lib/views/repositories/github/manifest";
import type { GitHubAppSetupView } from "@/lib/views/repositories/wiring";

/** The public guide to the GitHub App: what it asks for and how to set it up by hand. */
export const GITHUB_GUIDE_URL =
  "https://github.com/ratel-ai/ratel/blob/main/docs/github-repositories.md";

/**
 * The card before this install has a GitHub App. An admin creates it with one button: the form
 * posts the manifest to GitHub, which creates the App and sends them back to
 * `/api/github/app-manifest`. A member, or an install without `RATEL_SECRET_KEY`, reads what to do.
 */
export function CreateGitHubApp({
  setup,
  restricted,
}: {
  setup: GitHubAppSetupView;
  restricted: boolean;
}) {
  return (
    <div className="flex flex-col items-start gap-4 rounded-lg border border-line bg-raised p-5">
      <div className="flex flex-col gap-1">
        <p className="text-sm text-fg">This install has no GitHub App yet.</p>
        <p className="text-ui text-fg-muted">{explanation(setup)}</p>
      </div>
      {setup.kind === "create" ? (
        <ManifestForm manifest={setup.manifest} state={setup.state} restricted={restricted} />
      ) : null}
      <a
        href={GITHUB_GUIDE_URL}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1.5 text-ui text-fg-muted underline-offset-4 hover:text-fg hover:underline"
      >
        Read the GitHub setup guide
        <ExternalLink className="size-3.5" aria-hidden />
      </a>
    </div>
  );
}

function explanation(setup: GitHubAppSetupView): string {
  switch (setup.kind) {
    case "create":
      return "Create it on GitHub with one click. GitHub creates the App with the permissions, events and addresses of this install, and Ratel keeps its keys.";
    case "needs_key":
      return "Set RATEL_SECRET_KEY on this install, so Ratel can keep the App's keys, then reload this page. Or set the GITHUB_APP_* variables by hand.";
    case "admin_only":
      return "Ask an admin of this organization to create it here.";
    case "ready":
      return "Some of its settings are missing: set GITHUB_APP_SLUG, GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET.";
  }
}

function ManifestForm({
  manifest,
  state,
  restricted,
}: {
  manifest: string;
  state: string;
  restricted: boolean;
}) {
  const [organization, setOrganization] = useState("");
  const inputId = useId();
  const action = manifestFormAction(state, organization);
  return (
    <form method="post" action={action ?? undefined} className="flex flex-col items-start gap-3">
      <input type="hidden" name="manifest" value={manifest} />
      <label htmlFor={inputId} className="flex flex-col gap-1 text-ui text-fg-muted">
        GitHub organization that owns the App (leave empty for your own account)
        <input
          id={inputId}
          value={organization}
          onChange={(event) => setOrganization(event.target.value)}
          placeholder="acme"
          autoComplete="off"
          aria-invalid={action === null}
          className="h-8 w-64 rounded-md border border-line bg-transparent px-2.5 text-ui text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus"
        />
      </label>
      {action === null ? (
        <p role="alert" className="text-ui text-danger">
          This is not a GitHub organization name.
        </p>
      ) : null}
      <Button type="submit" variant="primary" disabled={restricted || action === null}>
        Create GitHub App
      </Button>
    </form>
  );
}
