// Guest passes for the guide: create, list and revoke invite links.
//
//   npx tsx --env-file=.env.development.local scripts/guest-pass.ts create --label "Interviewer" [--days 7] [--requests 30] [--tokens 300000] [--origin http://127.0.0.1:3000]
//   npx tsx --env-file=.env.development.local scripts/guest-pass.ts list
//   npx tsx --env-file=.env.development.local scripts/guest-pass.ts revoke <id>
//
// For production (the main Neon branch) use --env-file=.env.local and add --production. The link is shown
// once; the database keeps only the token's hash.
import { parseArgs } from 'node:util';

import { neon } from '@neondatabase/serverless';
import { desc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/neon-http';

import * as schema from '../lib/db/schema';
import { assertWritableDatabase } from '../lib/db/target';
import { generateGuestToken, hashGuestToken } from '../lib/guest';

const url = process.env.NEON_DATABASE_URL;
if (!url) {
  console.error('NEON_DATABASE_URL is not set. Pass --env-file=.env.development.local.');
  process.exit(1);
}
const db = drizzle({ client: neon(url), schema });

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    label: { type: 'string' },
    days: { type: 'string', default: '7' },
    requests: { type: 'string', default: '30' },
    tokens: { type: 'string', default: '300000' },
    origin: { type: 'string', default: 'http://127.0.0.1:3000' },
    production: { type: 'boolean', default: false },
  },
});

const positiveInt = (name: string, value: string) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`--${name} must be a positive integer`);
  return n;
};

async function main() {
  const [command, arg] = positionals;
  if (command === 'create' || command === 'revoke') assertWritableDatabase();
  if (command === 'create') {
    if (!values.label) throw new Error('--label is required (who the pass is for)');
    const token = generateGuestToken();
    const days = positiveInt('days', values.days);
    const [pass] = await db
      .insert(schema.guestInvites)
      .values({
        tokenHash: hashGuestToken(token),
        label: values.label,
        expiresAt: new Date(Date.now() + days * 86_400_000),
        budgetRequests: positiveInt('requests', values.requests),
        budgetTokens: positiveInt('tokens', values.tokens),
      })
      .returning();
    console.log(`Pass ${pass.id} for "${pass.label}", expires ${pass.expiresAt.toISOString()}`);
    console.log(`Budget: ${pass.budgetRequests} questions, ${pass.budgetTokens} tokens`);
    console.log(`Link (shown once): ${new URL(`/guest/${token}`, values.origin)}`);
    return;
  }
  if (command === 'list') {
    const rows = await db
      .select({
        id: schema.guestInvites.id,
        label: schema.guestInvites.label,
        expiresAt: schema.guestInvites.expiresAt,
        redeemedAt: schema.guestInvites.redeemedAt,
        revokedAt: schema.guestInvites.revokedAt,
        budgetRequests: schema.guestInvites.budgetRequests,
        questions: sql<number>`(select count(*) from usage_events u where u.guest_invite_id = ${schema.guestInvites.id} and u.kind = 'chat')`,
      })
      .from(schema.guestInvites)
      .orderBy(desc(schema.guestInvites.createdAt));
    console.table(rows);
    return;
  }
  if (command === 'revoke' && arg) {
    const [row] = await db
      .update(schema.guestInvites)
      .set({ revokedAt: sql`now()` })
      .where(eq(schema.guestInvites.id, arg))
      .returning({ id: schema.guestInvites.id });
    console.log(row ? `Revoked ${row.id}` : `No pass ${arg}`);
    return;
  }
  console.error('Usage: guest-pass.ts create --label <who> | list | revoke <id>');
  process.exit(1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
