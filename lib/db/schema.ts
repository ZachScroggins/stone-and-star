import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { KEY_SOURCES, MODEL_ROLES, USAGE_KINDS } from '@/lib/vocab';

// App tables (planning handoff, section 8). Closed vocabularies are text plus CHECK
// constraints from vocab.ts, never Postgres enums. `user_id` is plain text with no
// foreign key into `neon_auth`; guests are `guest:<invite id>`. Migrations are
// additive once data matters.

/** `col IN ('a', 'b')` for a CHECK constraint. Values come from vocab.ts, never input. */
const oneOf = (column: string, values: readonly string[]) =>
  sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(', ')})`);

/** Short-lived guest passes for interviewers and reviewers, on the owner's key. */
export const guestInvites = pgTable(
  'guest_invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** SHA-256 of the token; the token itself is shown once and never stored. */
    tokenHash: text('token_hash').notNull().unique(),
    label: text('label').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** Single use: the first redemption binds the pass to that browser. */
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /** Guide questions allowed. */
    budgetRequests: integer('budget_requests').notNull(),
    /** Input + output tokens allowed, across chat and guard calls. */
    budgetTokens: integer('budget_tokens').notNull(),
  },
  (t) => [
    check('guest_invites_budgets_positive', sql`${t.budgetRequests} > 0 AND ${t.budgetTokens} > 0`),
  ]
);

/**
 * One row per model call (chat, guard, ingest). Inserted when the call starts, so
 * concurrent requests count against limits; tokens are filled in when it ends.
 */
export const usageEvents = pgTable(
  'usage_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    userId: text('user_id').notNull(),
    guestInviteId: uuid('guest_invite_id').references(() => guestInvites.id),
    requestId: text('request_id').notNull(),
    kind: text('kind').notNull(),
    keySource: text('key_source').notNull(),
    role: text('role').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
  },
  (t) => [
    index('usage_events_user_created_idx').on(t.userId, t.createdAt),
    index('usage_events_guest_idx').on(t.guestInviteId),
    check('usage_events_kind_check', oneOf('kind', USAGE_KINDS)),
    check('usage_events_key_source_check', oneOf('key_source', KEY_SOURCES)),
    check('usage_events_role_check', oneOf('role', MODEL_ROLES)),
  ]
);

/** App-owned bans, so swapping auth providers is a code change. */
export const userBans = pgTable('user_bans', {
  userId: text('user_id').primaryKey(),
  reason: text('reason').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  /** Null: permanent. */
  expiresAt: timestamp('expires_at', { withTimezone: true }),
});

export const TOOL_CALL_STATUSES = ['ok', 'error'] as const;

/** Every guide tool call: what was asked, a summary of what came back, and how long it took. */
export const toolCalls = pgTable(
  'tool_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    requestId: text('request_id').notNull(),
    userId: text('user_id').notNull(),
    tool: text('tool').notNull(),
    schemaVersion: integer('schema_version').notNull(),
    input: jsonb('input').notNull(),
    outputSummary: text('output_summary').notNull(),
    status: text('status').notNull(),
    latencyMs: integer('latency_ms').notNull(),
  },
  (t) => [
    index('tool_calls_request_idx').on(t.requestId),
    check('tool_calls_status_check', oneOf('status', TOOL_CALL_STATUSES)),
  ]
);
