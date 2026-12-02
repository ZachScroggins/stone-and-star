'use client';

import { Streamdown } from 'streamdown';
import 'streamdown/styles.css';

import { guardLine, type Names, toolLine, type TraceLine } from '@/lib/ai/trace';
import { guideToolCalls, type GuideUIMessage } from '@/lib/ai/ui';
import type { SourceRef } from '@/lib/contracts/tools';
import { cn } from '@/lib/utils';

/** Marker for a trace line: stone for the records, star for the scene. */
function Marker({ line }: { line: TraceLine }) {
  return (
    <span
      aria-hidden
      className={cn(
        'mt-[0.45em] size-2 shrink-0 rotate-45',
        line.kind === 'scene'
          ? 'bg-star'
          : line.kind === 'data'
            ? 'bg-stone'
            : 'bg-muted-foreground',
        line.status === 'running' && 'animate-pulse motion-reduce:animate-none',
        line.status === 'error' && 'bg-transparent ring-1 ring-destructive'
      )}
    />
  );
}

function Trace({ lines, streaming }: { lines: TraceLine[]; streaming: boolean }) {
  if (lines.length === 0) return null;
  // While the answer streams, the summary shows the step in progress (or the last one).
  const running = lines.findLast((l) => l.status === 'running') ?? lines.at(-1);
  const steps = `${lines.length} step${lines.length === 1 ? '' : 's'}`;
  return (
    <details className="group text-xs text-muted-foreground">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        {streaming && running ? (
          <>
            <Marker line={running} />
            <span className="text-foreground/80">
              {running.text}
              {running.status === 'running' ? '…' : ''}
            </span>
          </>
        ) : (
          <span>
            What the guide did: {steps}
            <span className="ml-1 inline-block transition-transform group-open:rotate-90 motion-reduce:transition-none">
              ›
            </span>
          </span>
        )}
      </summary>
      <ol className="mt-1 grid gap-1.5 border-l border-foreground/10 pl-3">
        {lines.map((l) => (
          <li key={l.id} className="flex gap-2">
            <Marker line={l} />
            <span className={cn(l.status === 'error' && 'text-destructive')}>{l.text}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

function Sources({ sources }: { sources: SourceRef[] }) {
  if (sources.length === 0) return null;
  return (
    <div className="grid gap-1.5">
      <h4 className="text-xs font-semibold text-foreground">Sources behind the records it found</h4>
      <ul className="grid gap-1.5 text-xs text-muted-foreground">
        {sources.map((s) => (
          <li key={s.slug}>
            {s.url ? (
              <a
                href={s.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-foreground underline underline-offset-4"
              >
                {s.title}
              </a>
            ) : (
              <span className="text-foreground">{s.title}</span>
            )}
            {s.authors.length ? `, ${s.authors.join(', ')}` : ''}
            {s.unverified ? (
              <span className="ml-1.5 border-l-2 border-ember pl-1.5">not yet checked</span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One question, what the guide did, its answer and the sources behind it. */
export function GuideTurn({
  question,
  answer,
  streaming,
  names,
}: {
  question: GuideUIMessage;
  answer: GuideUIMessage | null;
  streaming: boolean;
  names: Names;
}) {
  const text = (m: GuideUIMessage) =>
    m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n\n');

  const calls = answer ? guideToolCalls(answer) : [];
  const guard = answer?.parts.findLast((p) => p.type === 'data-guard');
  const lines: TraceLine[] = [
    ...(guard?.type === 'data-guard' ? [guardLine(guard.data.status)] : []),
    ...calls.map((c) => toolLine(c, names)),
  ];

  const sources = new Map<string, SourceRef>();
  let placeholders = false;
  for (const c of calls) {
    if (c.name === 'searchEvidence' && c.output) {
      for (const s of c.output.sources) sources.set(s.slug, s);
      placeholders ||= c.output.results.some((r) => r.unverified);
    }
    if (c.name === 'getMeasurement' && c.output) {
      placeholders ||= c.output.measurements.some((m) => m.unverified);
    }
  }

  const answerText = answer ? text(answer) : '';
  return (
    <li className="grid gap-3">
      <p className="font-heading text-lg/snug font-semibold">
        <span className="sr-only">You asked: </span>
        {text(question)}
      </p>
      <Trace lines={lines} streaming={streaming} />
      {answerText ? (
        <div>
          <span className="sr-only">The guide answered: </span>
          <Streamdown isAnimating={streaming} className="guide-answer">
            {answerText}
          </Streamdown>
        </div>
      ) : streaming && lines.length === 0 ? (
        <p className="text-muted-foreground">Thinking…</p>
      ) : null}
      {placeholders && !streaming ? (
        <p className="border-l-2 border-ember pl-3 text-xs/relaxed text-muted-foreground">
          This answer rests on placeholder records that haven’t been checked against a source yet.
        </p>
      ) : null}
      {!streaming ? <Sources sources={[...sources.values()]} /> : null}
    </li>
  );
}
