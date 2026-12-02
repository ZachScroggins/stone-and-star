'use client';

import { useActionState, useId } from 'react';

import { reviewCandidate } from '@/app/admin/review/actions';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { RECEPTION_LABELS } from '@/lib/facts/format';
import { REVIEW_NOTE_MAX, type ReviewState } from '@/lib/ingest/review-action';
import { RECEPTION } from '@/lib/vocab';

const initial: ReviewState = { status: 'idle' };

/**
 * Approve or reject one candidate. Approval is offered only when the passage verified
 * and the payload is valid (`blockers` lists why not); the server checks again. A new
 * claim needs its reception chosen here, because a person sets labels.
 */
export function ReviewForm({
  candidateId,
  needsReception,
  blockers,
}: {
  candidateId: string;
  needsReception: boolean;
  blockers: string[];
}) {
  const [state, action, pending] = useActionState(reviewCandidate, initial);
  const id = useId();
  const done = state.status === 'done';
  const canApprove = blockers.length === 0;

  return (
    <form action={action} className="space-y-4" aria-describedby={`${id}-status`}>
      <input type="hidden" name="candidateId" value={candidateId} />
      {needsReception && canApprove ? (
        <div className="space-y-2">
          <Label htmlFor={`${id}-reception`}>Reception for the new claim</Label>
          <NativeSelect
            id={`${id}-reception`}
            name="reception"
            defaultValue=""
            disabled={done || pending}
            aria-describedby={`${id}-reception-hint`}
            className="w-full [&_select]:h-11 [&_select]:text-base"
          >
            <NativeSelectOption value="">Choose before approving</NativeSelectOption>
            {RECEPTION.map((r) => (
              <NativeSelectOption key={r} value={r}>
                {RECEPTION_LABELS[r]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <p id={`${id}-reception-hint`} className="text-xs/relaxed text-muted-foreground">
            Where it stands among specialists. Recorded as your label, with no cited basis yet.
          </p>
        </div>
      ) : null}
      <div className="space-y-2">
        <Label htmlFor={`${id}-note`}>
          Reviewer note <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Textarea
          id={`${id}-note`}
          name="note"
          maxLength={REVIEW_NOTE_MAX}
          disabled={done || pending}
          className="min-h-20 text-base md:text-sm"
        />
      </div>
      {!canApprove ? (
        <div id={`${id}-blockers`} className="border-l-2 border-foreground/30 pl-3 text-sm/relaxed">
          <p className="font-medium">Can’t be approved</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
            {blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          name="intent"
          value="approve"
          disabled={!canApprove || done || pending}
          aria-describedby={canApprove ? undefined : `${id}-blockers`}
          className="h-11 min-w-36 px-4 text-sm"
        >
          Approve and publish
        </Button>
        <Button
          type="submit"
          name="intent"
          value="reject"
          variant="outline"
          disabled={done || pending}
          className="h-11 min-w-24 px-4 text-sm"
        >
          Reject
        </Button>
      </div>
      <div id={`${id}-status`} role="status" aria-live="polite" className="text-sm/relaxed">
        {pending ? <p className="text-muted-foreground">Saving…</p> : null}
        {state.status === 'done' ? <p className="font-medium">{state.message}</p> : null}
        {state.status === 'error' ? (
          <ul className="space-y-0.5 text-destructive">
            {state.errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </form>
  );
}
