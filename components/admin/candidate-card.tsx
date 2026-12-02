import type { ReactNode } from 'react';

import { BasisTag, ReceptionChip } from '@/components/panel/labels';
import { type Candidate, PAYLOAD_SCHEMAS } from '@/lib/contracts/ingestion';
import { MEASUREMENT_PROPERTIES } from '@/lib/contracts/site';
import { CONDITION_LABELS, formatYearRange } from '@/lib/facts/format';
import type { QueueItem } from '@/lib/ingest/review-db';

import { ReviewForm } from './review-form';

const KIND_LABELS: Record<QueueItem['kind'], string> = {
  measurement: 'Measurement',
  event: 'Timeline event',
  claim: 'Claim',
  label: 'Claim label',
};

/** The payload parsed for display, or null when it fails its contract. */
function parsed(item: QueueItem): Candidate | null {
  const result = PAYLOAD_SCHEMAS[item.kind].safeParse(item.payload);
  return result.success ? ({ kind: item.kind, payload: result.data } as Candidate) : null;
}

function Field({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_1fr] gap-3 py-1.5 text-sm/relaxed">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0 wrap-break-word">{children}</dd>
    </div>
  );
}

const Slug = ({ children }: { children: string }) => (
  <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.8125rem]">{children}</code>
);

function unitOf(property: keyof typeof MEASUREMENT_PROPERTIES) {
  return MEASUREMENT_PROPERTIES[property].unit === 'deg' ? '°' : ' m';
}

/** The headline: what this candidate would add to the public pages. */
function Headline({ candidate }: { candidate: Candidate }) {
  switch (candidate.kind) {
    case 'measurement': {
      const m = candidate.payload;
      return (
        <>
          {MEASUREMENT_PROPERTIES[m.property].label} {m.value}
          {unitOf(m.property)}
        </>
      );
    }
    case 'event':
      return <>{candidate.payload.title}</>;
    case 'claim':
      return <>{candidate.payload.statement}</>;
    case 'label':
      return <>New labels for {candidate.payload.claimSlug}</>;
  }
}

function PayloadFields({ candidate }: { candidate: Candidate }) {
  switch (candidate.kind) {
    case 'measurement': {
      const m = candidate.payload;
      const unit = unitOf(m.property);
      return (
        <>
          <Field term="Structure">
            <Slug>{m.structureSlug}</Slug>
          </Field>
          <Field term="Condition">{CONDITION_LABELS[m.condition]}</Field>
          <Field term="Value">
            {m.value}
            {unit}
            {m.uncertainty !== undefined ? ` ± ${m.uncertainty}${unit}` : ''}
          </Field>
          <Field term="As stated">
            {m.stated.value} {m.stated.unit}
            {m.stated.uncertainty !== undefined ? ` ± ${m.stated.uncertainty}` : ''}
          </Field>
          {m.method ? <Field term="Method">{m.method}</Field> : null}
          <Field term="Preferred">No. Choosing a preferred value is a separate step.</Field>
        </>
      );
    }
    case 'event': {
      const e = candidate.payload;
      return (
        <>
          <Field term="Where">
            <Slug>{e.structureSlug ?? e.siteSlug}</Slug>
          </Field>
          <Field term="Dates">{formatYearRange(e.start, e.end, e.precision)}</Field>
          <Field term="As stated">
            {e.stated.start.year} {e.stated.start.era} to {e.stated.end.year} {e.stated.end.era}
          </Field>
          <Field term="Precision">{e.precision}</Field>
        </>
      );
    }
    case 'claim': {
      const c = candidate.payload;
      return (
        <>
          <Field term="Where">
            <Slug>{c.structureSlug ?? c.siteSlug}</Slug>
          </Field>
          <Field term="Basis">
            <BasisTag value={c.basis} />
          </Field>
          <Field term="Attributed to">
            {c.attributedTo.length > 0 ? c.attributedTo.join(', ') : 'Nobody named'}
          </Field>
          <Field term="Reception">Set by you below</Field>
        </>
      );
    }
    case 'label': {
      const l = candidate.payload;
      return (
        <>
          <Field term="Claim">
            <Slug>{l.claimSlug}</Slug>
          </Field>
          <Field term="Proposed">
            <span className="flex flex-wrap gap-1.5">
              <ReceptionChip value={l.reception} />
              <BasisTag value={l.basis} />
            </span>
          </Field>
        </>
      );
    }
  }
}

/** The quote inside the snapshot text around it, as the source has it. */
function Passage({ item }: { item: QueueItem }) {
  if (!item.context) {
    return (
      <div className="space-y-2">
        <blockquote className="font-heading text-xl/snug text-muted-foreground italic line-through decoration-1">
          {item.quote}
        </blockquote>
        <p className="text-sm text-muted-foreground">
          This quote was not found in the snapshot, so it can’t cite anything.
        </p>
      </div>
    );
  }
  const { before, match, after, clippedStart, clippedEnd } = item.context;
  return (
    <blockquote className="font-heading text-xl/relaxed whitespace-pre-line text-foreground/60">
      {clippedStart ? '… ' : null}
      {before}
      <mark className="rounded-sm bg-stone/15 box-decoration-clone px-0.5 text-foreground underline decoration-stone decoration-2 underline-offset-4">
        {match}
      </mark>
      {after}
      {clippedEnd ? ' …' : null}
    </blockquote>
  );
}

function Checks({ item }: { item: QueueItem }) {
  const rows: { label: string; detail: ReactNode }[] = [];
  rows.push({
    label: item.passageVerified ? 'Passage found' : 'Passage not found',
    detail: item.passageVerified
      ? item.quoteOccurrences > 1
        ? `Verbatim, but in ${item.quoteOccurrences} places. The first is highlighted; check it’s the right one.`
        : 'Verbatim in the snapshot, once.'
      : 'No verbatim match after normalizing quote marks, dashes and spaces.',
  });
  for (const f of item.findings) {
    rows.push({
      label: f.type === 'duplicate' ? 'Possible duplicate' : 'Conflicts with',
      detail: (
        <>
          {f.recordKind} <Slug>{f.recordSlug}</Slug>: {f.reason}.
          {f.type === 'conflict' && f.recordKind === 'measurement'
            ? ' Approving adds a second value; the existing one stays.'
            : null}
        </>
      ),
    });
  }
  for (const e of item.validationErrors) rows.push({ label: 'Validation error', detail: e });
  return (
    <ul className="space-y-2.5">
      {rows.map((r, i) => (
        <li key={i} className="text-sm/relaxed">
          <span className="font-medium">{r.label}.</span>{' '}
          <span className="text-muted-foreground">{r.detail}</span>
        </li>
      ))}
    </ul>
  );
}

export function CandidateCard({ item }: { item: QueueItem }) {
  const candidate = parsed(item);
  const headingId = `candidate-${item.id}`;
  return (
    <article
      aria-labelledby={headingId}
      className="grid gap-x-10 gap-y-6 border-t py-8 lg:grid-cols-[minmax(0,1fr)_22rem]"
    >
      <div className="min-w-0 space-y-5">
        <header className="space-y-1">
          <p className="text-sm text-muted-foreground">
            {KIND_LABELS[item.kind]}, {item.locatorLabel}
          </p>
          <h3 id={headingId} className="text-lg/snug font-semibold text-balance">
            {candidate ? <Headline candidate={candidate} /> : 'Payload failed its contract'}
          </h3>
        </header>
        <Passage item={item} />
        <Checks item={item} />
      </div>
      <div className="min-w-0 space-y-6">
        <section aria-label="What would be published">
          {candidate ? (
            <dl className="divide-y">
              <PayloadFields candidate={candidate} />
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">
              The stored payload doesn’t match the {KIND_LABELS[item.kind].toLowerCase()} contract.
            </p>
          )}
          <details className="mt-3 text-sm">
            <summary className="inline-flex min-h-11 cursor-pointer items-center rounded-md text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
              Stored payload
            </summary>
            <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs/relaxed">
              {JSON.stringify(item.payload, null, 2)}
            </pre>
            <p className="mt-2 text-xs text-muted-foreground">
              {item.model}, prompt {item.promptVersion}
            </p>
          </details>
        </section>
        <ReviewForm
          candidateId={item.id}
          needsReception={item.kind === 'claim'}
          blockers={item.blockers}
        />
      </div>
    </article>
  );
}
