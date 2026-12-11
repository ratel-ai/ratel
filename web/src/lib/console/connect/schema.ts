import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { apiKeys, projects } from "@/lib/platform/projects/schema";

/**
 * `ratel connect` grants (contract v1): each is one way for a machine to get one project's key,
 * used once: an ingest key, or one that may also push sandboxes when the person said so.
 *
 * - `code`: a connect code a person minted in the console for a project. `secret_hash` is the
 *   code's hash.
 * - `device`: a CLI's device-flow request (RFC 8628). `secret_hash` is the device code's hash;
 *   `user_code` is what the person confirms on /connect, where they pick the project and approve
 *   or deny it.
 *
 * Status: `pending` until a person decides a device (`approved`, `denied`) and until the key is
 * issued (`used`). Only hashes are stored; the key itself goes to the caller once and is never kept
 * here. `api_key_id` is the key it issued, so the API keys page can say how a key was made.
 */
export const connectGrants = pgTable(
  "connect_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").$type<ConnectGrantKind>().notNull(),
    secretHash: text("secret_hash").notNull(),
    userCode: text("user_code"),
    // Set when a code is minted, or when a person approves a device.
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    // What the CLI said it is and where it runs (the device flow); the host of a claim otherwise.
    client: text("client"),
    host: text("host"),
    // The address that asked for a device code.
    requestedFrom: text("requested_from"),
    // The person who minted the code (an identity-provider id).
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    status: text("status").$type<ConnectGrantStatus>().notNull().default("pending"),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    // When and from which address the key was issued.
    usedAt: timestamp("used_at", { withTimezone: true }),
    usedFrom: text("used_from"),
    apiKeyId: uuid("api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    // The scopes of the key a code issues, as the person chose them when it was minted. Null on a
    // grant made before them, and on a device: an ingest key.
    scopes: text("scopes").array(),
  },
  (t) => [
    uniqueIndex("connect_grants_secret_hash_idx").on(t.secretHash),
    index("connect_grants_user_code_idx").on(t.userCode),
    index("connect_grants_api_key_id_idx").on(t.apiKeyId),
    index("connect_grants_project_id_idx").on(t.projectId),
  ],
);

export type ConnectGrantKind = "code" | "device";
export type ConnectGrantStatus = "pending" | "approved" | "denied" | "used";
export type ConnectGrant = typeof connectGrants.$inferSelect;
export type NewConnectGrant = typeof connectGrants.$inferInsert;
