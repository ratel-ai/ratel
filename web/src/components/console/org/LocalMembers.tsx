"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import { useState, useTransition } from "react";
import {
  changeMemberRoleAction,
  createMemberInviteAction,
  removeMemberAction,
  revokeMemberInviteAction,
} from "@/app/(console)/org/[orgSlug]/team/actions";

type Role = "admin" | "member";
type Member = { id: string; name: string; email: string; role: Role; you: boolean };
type Invite = { id: string; role: Role; expiresAt: string };
type Result = { ok: true } | { ok: false; message: string };

/**
 * The open-source edition's Members (ADR-0021), for an organization admin: the people, the invite
 * links that still work, and the actions. A new link is shown once, here; the table keeps only
 * its hash.
 */
export function LocalMembers({
  slug,
  members,
  invites,
}: {
  slug: string;
  members: Member[];
  invites: Invite[];
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const admins = members.filter((m) => m.role === "admin").length;

  const run = (action: () => Promise<Result>) =>
    start(async () => {
      setError(null);
      const result = await action();
      if (!result.ok) setError(result.message);
    });

  const invite = (role: Role) =>
    start(async () => {
      setError(null);
      const result = await createMemberInviteAction(slug, role);
      if (result.ok) setLink(result.link);
      else setError(result.message);
    });

  return (
    <div className="flex flex-col gap-8">
      {error ? (
        <Callout tone="danger" title="Not done">
          {error}
        </Callout>
      ) : null}
      <Section
        title="People"
        description="Admins manage members and the organization's settings; members use the console."
        surface
      >
        <ul className="divide-y divide-line">
          {members.map((member) => {
            const lastAdmin = member.role === "admin" && admins <= 1;
            return (
              <li key={member.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-ui font-medium text-fg">
                    {member.name}
                    {member.you ? <span className="text-fg-subtle"> (you)</span> : null}
                  </p>
                  <p className="truncate text-xs text-fg-subtle">{member.email}</p>
                </div>
                <Badge tone={member.role === "admin" ? "accent" : "neutral"}>{member.role}</Badge>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending || lastAdmin}
                  title={lastAdmin ? "The install needs an admin" : undefined}
                  onClick={() =>
                    run(() =>
                      changeMemberRoleAction(
                        slug,
                        member.id,
                        member.role === "admin" ? "member" : "admin",
                      ),
                    )
                  }
                >
                  {member.role === "admin" ? "Make member" : "Make admin"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending || lastAdmin}
                  onClick={() => {
                    if (window.confirm(`Remove ${member.name}? They are signed out at once.`)) {
                      run(() => removeMemberAction(slug, member.id));
                    }
                  }}
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      </Section>
      <Section
        title="Invite links"
        description="A link lets one person in, once, within 7 days. Copy it and send it yourself: no email is sent."
        actions={
          <>
            <Button size="sm" disabled={pending} onClick={() => invite("member")}>
              Invite a member
            </Button>
            <Button size="sm" disabled={pending} onClick={() => invite("admin")}>
              Invite an admin
            </Button>
          </>
        }
      >
        {link ? (
          <Callout tone="info" title="Copy this link now: it is shown once.">
            <code className="break-all text-xs">{link}</code>
            <div className="mt-2">
              <Button size="sm" onClick={() => void navigator.clipboard.writeText(link)}>
                Copy
              </Button>
            </div>
          </Callout>
        ) : null}
        {invites.length ? (
          <ul className="divide-y divide-line rounded-lg border border-line bg-raised">
            {invites.map((open) => (
              <li key={open.id} className="flex items-center gap-3 px-4 py-2.5">
                <p className="flex-1 text-ui text-fg-muted">
                  For a{open.role === "admin" ? "n admin" : " member"}, works until{" "}
                  {new Date(open.expiresAt).toLocaleString()}
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => run(() => revokeMemberInviteAction(slug, open.id))}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ui text-fg-subtle">No open invite link.</p>
        )}
      </Section>
    </div>
  );
}
