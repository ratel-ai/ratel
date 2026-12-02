import { pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * Both are keyed on the organization id with no foreign key: identity is the edition's (ADR-0004),
 * as in `sample_project_seeds`. The secrets are sealed (`platform/secret-box`) for the row.
 */

/** The Slack app an organization saved; unused where the edition supplies one. */
export const slackApps = pgTable("slack_apps", {
  organizationId: uuid("organization_id").primaryKey(),
  clientId: text("client_id").notNull(),
  sealedSecret: text("sealed_secret").notNull(),
  // Null for an app saved before the buttons: Slack's requests are refused until it is saved again.
  sealedSigningSecret: text("sealed_signing_secret"),
  updatedBy: text("updated_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** The one Slack workspace of an organization. */
export const slackConnections = pgTable("slack_connections", {
  organizationId: uuid("organization_id").primaryKey(),
  teamId: text("team_id").notNull(),
  teamName: text("team_name").notNull(),
  sealedToken: text("sealed_token").notNull(),
  // Slack refused the token: someone must connect again.
  lostAt: timestamp("lost_at", { withTimezone: true }),
  connectedBy: text("connected_by").notNull(),
  /** The scopes Slack granted at the install. Null for a connection made before they were kept. */
  scopes: text("scopes").array(),
  connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A Slack user of a workspace, linked to the Ratel user who proved that they are that Slack user
 * (Sign in with Slack) while signed in to Ratel. One link per organization: a workspace may be
 * connected to more than one.
 */
export const slackUserLinks = pgTable(
  "slack_user_links",
  {
    organizationId: uuid("organization_id").notNull(),
    teamId: text("team_id").notNull(),
    slackUserId: text("slack_user_id").notNull(),
    // The Ratel user's `externalId`: the author of a change, as on every other surface.
    userId: text("user_id").notNull(),
    userName: text("user_name").notNull(),
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.teamId, table.slackUserId] })],
);
