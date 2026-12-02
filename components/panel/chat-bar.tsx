'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { ArrowUp, KeyRound, RotateCcw, Square, X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import { GuideAccessPanel } from '@/components/chat/guide-access-panel';
import { GuideTurn } from '@/components/chat/guide-turn';
import { API_KEY_HEADER, readStoredKey, useGuideAccess } from '@/components/chat/use-guide-access';
import type { Names } from '@/lib/ai/trace';
import { guideToolCalls, type GuideUIMessage } from '@/lib/ai/ui';
import type { SceneAction } from '@/lib/scene/actions';
import { useEdgeFade } from '@/lib/use-edge-fade';
import { cn } from '@/lib/utils';

const GUEST_NOTICES: Record<string, string> = {
  used: 'That guest link was already opened in another browser. Each link works in one browser only.',
  invalid: 'That guest link isn’t valid or has expired.',
};

/** Turns: each visitor question with the guide's answer to it. */
function toTurns(messages: GuideUIMessage[]) {
  const turns: { question: GuideUIMessage; answer: GuideUIMessage | null }[] = [];
  for (const m of messages) {
    if (m.role === 'user') turns.push({ question: m, answer: null });
    else if (m.role === 'assistant' && turns.length) turns[turns.length - 1].answer = m;
  }
  return turns;
}

/**
 * The floating chat bar: suggestions, the question input and the answer card. The
 * guide searches the site's records, does the math with deterministic tools and
 * moves the scene; the card shows what it did, its answer and its sources.
 */
export function ChatBar({
  suggestions,
  draft,
  onDraft,
  quiet = false,
  localModel,
  names,
  onSceneActions,
  className,
}: {
  suggestions: string[];
  draft: string;
  onDraft: (text: string) => void;
  /** Show suggestions only while typing (over the expanded panel, to keep it readable). */
  quiet?: boolean;
  /** The dev-only local Claude Code model is on: no key needed when signed in. */
  localModel: boolean;
  /** Display names for structure and anchor slugs. */
  names: Names;
  /** Applies the guide's checked scene changes through the scene store. */
  onSceneActions: (actions: SceneAction[]) => void;
  className?: string;
}) {
  const pathname = usePathname();
  const { access, signedIn, apiKey, saveKey, guest, refreshGuest, leaveGuest } =
    useGuideAccess(localModel);
  const [transport] = useState(
    () =>
      new DefaultChatTransport<GuideUIMessage>({
        api: '/api/chat',
        headers: (): Record<string, string> => {
          const key = readStoredKey();
          return key ? { [API_KEY_HEADER]: key } : {};
        },
      })
  );
  const { messages, sendMessage, status, error, stop, setMessages, regenerate, clearError } =
    useChat<GuideUIMessage>({
      transport,
      onFinish: () => {
        if (access.state === 'ready' && access.via === 'guest') void refreshGuest();
      },
    });

  // A failed guest link lands here with ?guest=<reason>; the scene's URL sync drops it.
  const [notice, setNotice] = useState<string | null>(() => {
    const reason = new URLSearchParams(window.location.search).get('guest');
    return reason ? (GUEST_NOTICES[reason] ?? null) : null;
  });
  const [open, setOpen] = useState(notice !== null);
  const [showAccess, setShowAccess] = useState(false);
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [suggestionListRef, fade] = useEdgeFade<HTMLUListElement>();
  const busy = status === 'submitted' || status === 'streaming';
  const ready = access.state === 'ready';

  // Apply each checked scene change once, as soon as its tool result arrives.
  const applied = useRef(new Set<string>());
  useEffect(() => {
    for (const m of messages) {
      if (m.role !== 'assistant') continue;
      for (const call of guideToolCalls(m)) {
        if (call.name !== 'updateScene' || !call.output || applied.current.has(call.id)) continue;
        applied.current.add(call.id);
        if (call.output.applied.length) onSceneActions(call.output.applied);
      }
    }
  }, [messages, onSceneActions]);

  // Keep the newest answer in view while it streams.
  useEffect(() => {
    const el = scroller.current;
    if (el && busy) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  const turns = useMemo(() => toTurns(messages), [messages]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) {
      void stop();
      return;
    }
    const text = draft.trim();
    if (!text) return;
    setOpen(true);
    setNotice(null);
    if (!ready) {
      setShowAccess(true);
      return;
    }
    setShowAccess(false);
    if (error) clearError();
    void sendMessage({ text });
    onDraft('');
  };

  const accessLabel = !ready
    ? null
    : access.via === 'local'
      ? 'Local model (development)'
      : access.via === 'key'
        ? 'Your API key'
        : guest?.remainingRequests !== undefined
          ? `Guest pass: ${guest.remainingRequests} question${guest.remainingRequests === 1 ? '' : 's'} left`
          : 'Guest pass';

  const cardVisible = open && (turns.length > 0 || showAccess || notice !== null);

  return (
    <div className={cn('pointer-events-none flex w-full flex-col gap-2', className)}>
      {cardVisible ? (
        <section
          aria-label="The guide"
          className="pointer-events-auto flex max-h-[min(60svh,36rem)] flex-col overflow-hidden rounded-2xl border border-foreground/10 bg-background/92 text-sm/relaxed text-foreground shadow-lg backdrop-blur-md"
        >
          <header className="flex items-center gap-1 border-b border-foreground/10 py-1 pr-1 pl-4">
            <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {accessLabel ?? 'The guide'}
            </p>
            {signedIn && !localModel ? (
              <button
                type="button"
                onClick={() => setShowAccess((v) => !v)}
                aria-expanded={showAccess}
                aria-label="Your API key"
                className="flex size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <KeyRound aria-hidden className="size-4" />
              </button>
            ) : null}
            {turns.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  void stop();
                  setMessages([]);
                  clearError();
                  applied.current.clear();
                }}
                aria-label="Start a new conversation"
                className="flex size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <RotateCcw aria-hidden className="size-4" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Hide the guide"
              className="flex size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <X aria-hidden className="size-4" />
            </button>
          </header>

          <div ref={scroller} className="flex flex-col gap-6 overflow-y-auto p-4">
            {notice ? (
              <p role="status" className="border-l-2 border-ember pl-3 text-muted-foreground">
                {notice}
              </p>
            ) : null}

            {showAccess || (!ready && turns.length === 0) ? (
              <GuideAccessPanel
                access={access}
                signedIn={signedIn}
                localModel={localModel}
                apiKey={apiKey}
                onKey={saveKey}
                guestActive={Boolean(guest?.active)}
                onLeaveGuest={leaveGuest}
                signInHref={`/sign-in?next=${encodeURIComponent(pathname)}`}
              />
            ) : null}

            {turns.length > 0 ? (
              <ol aria-live="polite" className="flex flex-col gap-8">
                {turns.map((t, i) => (
                  <GuideTurn
                    key={t.question.id}
                    question={t.question}
                    answer={t.answer}
                    streaming={busy && i === turns.length - 1}
                    names={names}
                  />
                ))}
              </ol>
            ) : null}

            {error ? (
              <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <p className="text-destructive">
                  {error.message || 'The guide could not answer. Try again.'}
                </p>
                <button
                  type="button"
                  onClick={() => void regenerate()}
                  className="min-h-11 text-foreground underline underline-offset-4"
                >
                  Try again
                </button>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {!cardVisible && turns.length > 0 ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="pointer-events-auto min-h-11 self-start rounded-full border border-foreground/15 bg-background/80 px-4 text-sm text-foreground backdrop-blur-md hover:bg-background/95 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          Show the conversation
        </button>
      ) : null}

      <ul
        ref={suggestionListRef}
        style={fade}
        aria-label="Suggested questions"
        className={cn(
          'pointer-events-auto flex gap-2 overflow-x-auto scrollbar-none',
          // On phones (and over the expanded panel) suggestions show only while you type.
          !focused && !draft && (quiet ? 'hidden' : 'max-sm:hidden'),
          cardVisible && !focused && 'hidden'
        )}
      >
        {suggestions.map((s) => (
          <li key={s} className="shrink-0">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onDraft(s);
                input.current?.focus();
              }}
              className="min-h-11 rounded-full border border-foreground/15 bg-background/70 px-3.5 text-sm whitespace-nowrap text-foreground/90 backdrop-blur-md transition-colors hover:bg-background/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              {s}
            </button>
          </li>
        ))}
      </ul>

      <form
        onSubmit={submit}
        className="pointer-events-auto flex items-center gap-2 rounded-full border border-foreground/15 bg-background/85 p-1.5 pl-5 shadow-[0_20px_60px_-20px_rgb(0_0_0/0.7)] backdrop-blur-md focus-within:border-primary/60"
      >
        <label htmlFor="scene-chat" className="sr-only">
          Ask about Giza
        </label>
        <input
          ref={input}
          id="scene-chat"
          value={draft}
          maxLength={4000}
          onChange={(e) => onDraft(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder="Ask about Giza…"
          autoComplete="off"
          className="h-10 min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground sm:text-sm"
        />
        <button
          type="submit"
          disabled={!busy && !draft.trim()}
          aria-label={busy ? 'Stop the answer' : 'Ask'}
          className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40"
        >
          {busy ? (
            <Square aria-hidden className="size-4 fill-current" />
          ) : (
            <ArrowUp aria-hidden className="size-5" />
          )}
        </button>
      </form>
    </div>
  );
}
