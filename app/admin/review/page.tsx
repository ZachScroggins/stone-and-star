import type { Metadata } from 'next';
import { Suspense } from 'react';

import { CandidateCard } from '@/components/admin/candidate-card';
import { SiteHeader } from '@/components/site-chrome';
import { requireAdmin } from '@/lib/auth/server';
import { getDb } from '@/lib/db';
import { listReviewQueue, type QueueGroup } from '@/lib/ingest/review-db';

export const metadata: Metadata = {
  title: 'Review queue',
  robots: { index: false, follow: false },
};

// Owner only. proxy.ts answers 404 to everyone else before this renders; the queue
// itself checks again (requireAdmin) and reads cookies, so it renders per request
// inside the Suspense boundary. The static shell holds only the site header and an
// empty placeholder: no candidate data is ever prerendered.

export default function ReviewPage() {
  return (
    <div className="flex min-h-svh flex-col">
      <SiteHeader />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-8 pb-24 sm:px-8 sm:pt-12">
        <Suspense fallback={<div className="h-96" aria-busy="true" />}>
          <ReviewQueue />
        </Suspense>
      </main>
    </div>
  );
}

/** Only http(s) links: the snapshot URL comes from the ingest script's --url flag. */
function isWebUrl(url: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });

async function ReviewQueue() {
  await requireAdmin();
  const groups = await listReviewQueue(getDb());
  const count = groups.reduce((n, g) => n + g.items.length, 0);

  return (
    <>
      <header className="max-w-2xl">
        <h1 className="font-heading text-4xl font-semibold sm:text-5xl">Review queue</h1>
        <p className="mt-3 leading-relaxed text-muted-foreground">
          {count === 0
            ? 'Nothing is waiting.'
            : `${count} ${count === 1 ? 'candidate' : 'candidates'} from ${groups.length} ${groups.length === 1 ? 'source' : 'sources'}.`}{' '}
          Approving publishes the passage as evidence and the record that cites it. Nothing here is
          public until you do.
        </p>
      </header>
      {count === 0 ? (
        <p className="mt-10 max-w-2xl text-sm/relaxed text-muted-foreground">
          Add candidates by running <code className="font-mono">scripts/ingest.ts</code> on a source
          snapshot.
        </p>
      ) : (
        groups.map((group) => <SourceGroup key={group.snapshotId} group={group} />)
      )}
    </>
  );
}

function SourceGroup({ group }: { group: QueueGroup }) {
  const headingId = `source-${group.snapshotId}`;
  return (
    <section aria-labelledby={headingId} className="mt-14">
      <div className="space-y-1.5 pb-4">
        <h2 id={headingId} className="font-heading text-3xl/tight font-semibold">
          {group.sourceTitle ?? group.sourceSlug}
        </h2>
        <p className="text-sm/relaxed text-muted-foreground">
          <code className="font-mono">{group.sourceSlug}</code>, snapshot retrieved{' '}
          {dateFormat.format(group.retrievedAt)}, sha256 {group.contentHash.slice(0, 12)}.
          {group.sourceTitle ? null : ' Not registered in sources yet.'}
          {group.url && isWebUrl(group.url) ? (
            <>
              {' '}
              <a
                href={group.url}
                className="underline underline-offset-4 hover:text-foreground"
                rel="noreferrer"
                target="_blank"
              >
                Open the source
              </a>
            </>
          ) : null}
        </p>
        {group.note ? (
          <p className="max-w-2xl text-sm/relaxed text-muted-foreground">{group.note}</p>
        ) : null}
      </div>
      {group.items.map((item) => (
        <CandidateCard key={item.id} item={item} />
      ))}
    </section>
  );
}
