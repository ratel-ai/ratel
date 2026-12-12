# `views/members`

The open-source edition's Members (ADR-0027): list the people of the organization, invite one by a
single-use link (no mail server), make a person an admin or a member, and remove a person. The last
admin can be neither removed nor made a member.

`actions.ts` holds the actions and their one access check: an organization admin only, never a
project key. The console's server actions (`app/(console)/org/[orgSlug]/team/actions.ts`) and the
MCP operations (`lib/mcp/operations/members.ts`) both call them. Creating an invite is console-only:
its link is a secret, and an operation never returns one (`PARITY`).

The tables and their rules are the open-source session adapter's (`lib/adapters/oss/accounts/`).
The Cloud edition has its own Members page and never reaches these actions.
