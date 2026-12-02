import 'server-only';

import { and, eq, gt, isNull, sql, sum } from 'drizzle-orm';
import { cookies } from 'next/headers';

import { getDb, schema } from '@/lib/db';
import { GUEST_COOKIE, hashGuestToken, isWellFormedGuestToken } from '@/lib/guest';
import type { KeySource, ModelRole } from '@/lib/vocab';

// Who is asking, and whether they may ask now. Every guide request records a usage
// row before the model runs, so concurrent requests count against the limits.

/** Signed-in visitors on their own key. Protects the server, not the key's bill. */
export const USER_LIMITS = { perMinute: 6, perDay: 150 };
/** Guests also have their pass's own request and token budget. */
export const GUEST_LIMITS = { perMinute: 4, perDay: 60 };

export type GuestPass = typeof schema.guestInvites.$inferSelect;

export type Caller =
  { kind: 'user'; userId: string } | { kind: 'guest'; userId: string; pass: GuestPass };

/** The active guest pass from this browser's cookie, or null. */
export async function getGuestPass(): Promise<GuestPass | null> {
  const token = (await cookies()).get(GUEST_COOKIE)?.value;
  if (!token || !isWellFormedGuestToken(token)) return null;
  const [pass] = await getDb()
    .select()
    .from(schema.guestInvites)
    .where(
      and(
        eq(schema.guestInvites.tokenHash, hashGuestToken(token)),
        isNull(schema.guestInvites.revokedAt),
        gt(schema.guestInvites.expiresAt, sql`now()`)
      )
    )
    .limit(1);
  return pass ?? null;
}

export async function guestSpend(passId: string) {
  const [row] = await getDb()
    .select({
      // Guard calls spend tokens but don't count as questions.
      requests: sql<number>`count(*) filter (where ${schema.usageEvents.kind} = 'chat')`,
      // Tokens on the owner's API key only: the local Claude Code path reports its own
      // multi-turn totals (hundreds of thousands per question) that cost the key nothing.
      tokens: sum(
        sql`case when ${schema.usageEvents.keySource} = 'dev_local' then 0 else coalesce(${schema.usageEvents.inputTokens}, 0) + coalesce(${schema.usageEvents.outputTokens}, 0) end`
      ),
    })
    .from(schema.usageEvents)
    .where(eq(schema.usageEvents.guestInviteId, passId));
  return { requests: Number(row?.requests ?? 0), tokens: Number(row?.tokens ?? 0) };
}

export function remaining(pass: GuestPass, spend: { requests: number; tokens: number }) {
  return {
    requests: Math.max(0, pass.budgetRequests - spend.requests),
    tokens: Math.max(0, pass.budgetTokens - spend.tokens),
  };
}

export async function isBanned(userId: string) {
  const [ban] = await getDb()
    .select({ userId: schema.userBans.userId })
    .from(schema.userBans)
    .where(
      and(
        eq(schema.userBans.userId, userId),
        sql`(${schema.userBans.expiresAt} is null or ${schema.userBans.expiresAt} > now())`
      )
    )
    .limit(1);
  return Boolean(ban);
}

export type Admission =
  { ok: true; usageId: string } | { ok: false; status: number; message: string };

/**
 * Records a chat request, then checks it against the caller's limits; a refused
 * request's row is deleted again. Recording first means two requests racing each
 * other both see each other.
 */
export async function admit(
  caller: Caller,
  request: { requestId: string; keySource: KeySource; model: string }
): Promise<Admission> {
  const db = getDb();
  if (await isBanned(caller.userId)) {
    return { ok: false, status: 403, message: 'This account can no longer use the guide.' };
  }

  if (caller.kind === 'guest') {
    const spend = await guestSpend(caller.pass.id);
    const left = remaining(caller.pass, spend);
    if (left.requests === 0 || left.tokens === 0) {
      return {
        ok: false,
        status: 402,
        message:
          'This guest pass has used its budget. Sign in and add your own key to keep asking.',
      };
    }
  }

  const [row] = await db
    .insert(schema.usageEvents)
    .values({
      userId: caller.userId,
      guestInviteId: caller.kind === 'guest' ? caller.pass.id : null,
      requestId: request.requestId,
      kind: 'chat',
      keySource: request.keySource,
      role: 'chat',
      model: request.model,
    })
    .returning({ id: schema.usageEvents.id });

  const limits = caller.kind === 'guest' ? GUEST_LIMITS : USER_LIMITS;
  const [recent] = await db
    .select({
      minute: sql<number>`count(*) filter (where ${schema.usageEvents.createdAt} > now() - interval '1 minute')`,
      day: sql<number>`count(*) filter (where ${schema.usageEvents.createdAt} > now() - interval '1 day')`,
    })
    .from(schema.usageEvents)
    .where(and(eq(schema.usageEvents.userId, caller.userId), eq(schema.usageEvents.kind, 'chat')));

  const minute = Number(recent?.minute ?? 0);
  const day = Number(recent?.day ?? 0);
  if (minute > limits.perMinute || day > limits.perDay) {
    await db.delete(schema.usageEvents).where(eq(schema.usageEvents.id, row.id));
    return {
      ok: false,
      status: 429,
      message:
        minute > limits.perMinute
          ? 'Too many questions in a minute. Wait a moment and try again.'
          : 'You’ve reached today’s limit. Try again tomorrow.',
    };
  }

  return { ok: true, usageId: row.id };
}

/** Fills in a chat row's tokens once the answer is done. */
export async function recordChatTokens(
  usageId: string,
  tokens: { inputTokens?: number; outputTokens?: number }
) {
  await getDb()
    .update(schema.usageEvents)
    .set({ inputTokens: tokens.inputTokens ?? null, outputTokens: tokens.outputTokens ?? null })
    .where(eq(schema.usageEvents.id, usageId));
}

/** Records a non-chat model call (the guard) against the caller. */
export async function recordUsage(
  caller: Caller,
  event: {
    requestId: string;
    kind: 'guard';
    role: ModelRole;
    keySource: KeySource;
    model: string;
    inputTokens?: number;
    outputTokens?: number;
  }
) {
  await getDb()
    .insert(schema.usageEvents)
    .values({
      userId: caller.userId,
      guestInviteId: caller.kind === 'guest' ? caller.pass.id : null,
      requestId: event.requestId,
      kind: event.kind,
      keySource: event.keySource,
      role: event.role,
      model: event.model,
      inputTokens: event.inputTokens ?? null,
      outputTokens: event.outputTokens ?? null,
    });
}

export async function recordToolCall(entry: {
  requestId: string;
  userId: string;
  tool: string;
  schemaVersion: number;
  input: unknown;
  outputSummary: string;
  status: 'ok' | 'error';
  latencyMs: number;
}) {
  await getDb().insert(schema.toolCalls).values(entry);
}
