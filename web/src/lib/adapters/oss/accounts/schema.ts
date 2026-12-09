import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/**
 * The open-source edition's people (ADR-0023): named accounts of its one organization, each an
 * admin or a member, who sign in with an email and a password. The Cloud edition keeps its own
 * users and never reads these tables, so their names carry the `local_` prefix.
 */
export const localAccounts = pgTable(
  "local_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /**
     * `SessionUser.externalId`: what the core keys a person's own rows on (agent threads, the
     * author of a change). The first admin takes `local-operator`, the one person of the releases
     * without a login, so an upgraded install keeps what that person had.
     */
    externalId: text("external_id").notNull(),
    /** Lower case and trimmed: the sign-in name, unique. */
    email: text("email").notNull(),
    name: text("name").notNull(),
    /** `scrypt$…` (`password.ts`); never the password. */
    passwordHash: text("password_hash").notNull(),
    role: text("role").notNull().default("member"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("local_accounts_email_idx").on(t.email),
    uniqueIndex("local_accounts_external_id_idx").on(t.externalId),
    check("local_accounts_role", sql`${t.role} in ('admin', 'member')`),
  ],
);

/** A signed-in browser: the cookie holds the token, this row only its SHA-256. */
export const localSessions = pgTable(
  "local_sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => localAccounts.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("local_sessions_account_idx").on(t.accountId)],
);

/**
 * The one-time token that lets the first admin be made, printed to the log at boot while the
 * install has no account. Only its SHA-256 is kept; the first admin's setup deletes every row.
 */
export const localSetupTokens = pgTable("local_setup_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

/**
 * A single-use link an admin copies to let one more person in (RTL-1999): no mail server is
 * needed. Only the token's SHA-256 is kept; the first use deletes the row.
 */
export const localInvites = pgTable(
  "local_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tokenHash: text("token_hash").notNull(),
    role: text("role").notNull().default("member"),
    createdBy: uuid("created_by").references(() => localAccounts.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("local_invites_token_hash_idx").on(t.tokenHash),
    check("local_invites_role", sql`${t.role} in ('admin', 'member')`),
  ],
);
