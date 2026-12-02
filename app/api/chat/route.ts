import {
  APICallError,
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  isStepCount,
  safeValidateUIMessages,
  streamText,
  toUIMessageStream,
} from 'ai';
import { after } from 'next/server';
import { z } from 'zod';

import {
  admit,
  type Caller,
  getGuestPass,
  recordChatTokens,
  recordToolCall,
  recordUsage,
} from '@/lib/access';
import { GUARD_REPLIES, screenQuestion } from '@/lib/ai/guard';
import { getModel, isLocalClaudeEnabled, MODEL_IDS } from '@/lib/ai/models';
import { GUARD_SYSTEM_PROMPT, GUIDE_SYSTEM_PROMPT } from '@/lib/ai/prompts';
import { buildTools } from '@/lib/ai/tools';
import type { GuideUIMessage } from '@/lib/ai/ui';
import { getCurrentUser } from '@/lib/auth/server';
import { TOOLS_SCHEMA_VERSION } from '@/lib/contracts/tools';
import { getSiteData } from '@/lib/data';
import type { ModelRole } from '@/lib/vocab';

export const maxDuration = 120;

/** Header that carries the visitor's own Anthropic key. Never logged or stored. */
export const API_KEY_HEADER = 'x-anthropic-key';

const MAX_MESSAGES = 40;
const MAX_TEXT_CHARS = 4000;
/** Tool rounds plus the final answer. */
const MAX_STEPS = 6;
const SITE_SLUG = 'giza';

const Body = z.object({
  messages: z.array(z.unknown()).min(1).max(MAX_MESSAGES),
});

/** Plain-text errors: `useChat` shows the response body as the error message. */
function textError(status: number, error: string) {
  return new Response(error, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Defense in depth only: `request.url` carries the server's own origin, so read the
 * Host header the browser sent. The real guard is `npm run dev:local`, which binds
 * the dev server to 127.0.0.1 so other devices can't reach it at all.
 */
function isLocalhost(request: Request) {
  const host = request.headers.get('host');
  if (!host) return false;
  try {
    return LOCAL_HOSTNAMES.has(new URL(`http://${host}`).hostname);
  } catch {
    return false;
  }
}

const modelLabel = (role: ModelRole, local: boolean) =>
  local ? `claude-code:${role === 'chat' ? 'sonnet' : 'haiku'}` : MODEL_IDS[role];

/** Never echo provider errors verbatim: they can include request details. */
function publicError(error: unknown) {
  if (APICallError.isInstance(error)) {
    if (error.statusCode === 401) return 'That API key was rejected by Anthropic.';
    if (error.statusCode === 429) return 'Rate limited by Anthropic. Try again shortly.';
    if (error.statusCode === 529) return 'Anthropic is overloaded. Try again shortly.';
  }
  console.error('[chat] model error', error instanceof Error ? error.name : 'unknown');
  return 'The guide could not answer. Try again.';
}

export async function POST(request: Request) {
  const local = isLocalClaudeEnabled();
  // The local Claude Code path uses the owner's subscription: owner's machine only.
  if (local && !isLocalhost(request)) {
    return textError(403, 'The local model is only available on localhost.');
  }

  const parsedBody = Body.safeParse(await request.json().catch(() => null));
  if (!parsedBody.success) {
    return textError(400, `Send between 1 and ${MAX_MESSAGES} messages.`);
  }
  const validated = await safeValidateUIMessages<GuideUIMessage>({
    messages: parsedBody.data.messages,
  });
  if (!validated.success) {
    return textError(400, 'Messages are malformed.');
  }
  const messages = validated.data;
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === 'text' && part.text.length > MAX_TEXT_CHARS) {
        return textError(413, `Keep each message under ${MAX_TEXT_CHARS} characters.`);
      }
    }
  }
  const last = messages.at(-1);
  const question =
    last?.role === 'user'
      ? last.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n')
      : '';
  if (!question.trim()) {
    return textError(400, 'Ask a question.');
  }

  // Who is asking: a signed-in visitor on their own key (access tier 2), or a guest
  // pass on the owner's key. A signed-in visitor without a key falls back to a pass.
  const user = await getCurrentUser();
  const visitorKey = request.headers.get(API_KEY_HEADER)?.trim() || undefined;
  let caller: Caller;
  let apiKey: string | undefined;
  let keySource: 'byok_anthropic' | 'guest';
  if (user && (local || visitorKey?.startsWith('sk-ant-'))) {
    caller = { kind: 'user', userId: user.id };
    apiKey = visitorKey;
    keySource = 'byok_anthropic';
  } else {
    const pass = await getGuestPass();
    if (!pass) {
      return user
        ? textError(401, 'Add your Anthropic API key to use the guide.')
        : textError(401, 'Sign in to ask the guide.');
    }
    caller = { kind: 'guest', userId: `guest:${pass.id}`, pass };
    apiKey = process.env.ANTHROPIC_API_KEY;
    keySource = 'guest';
    if (!local && !apiKey) {
      return textError(503, 'Guest passes aren’t available right now.');
    }
  }

  const requestId = crypto.randomUUID();
  const admission = await admit(caller, {
    requestId,
    keySource: local ? 'dev_local' : keySource,
    model: modelLabel('chat', local),
  });
  if (!admission.ok) return textError(admission.status, admission.message);

  // Usage and tool-call rows are written as the answer streams; keep the function
  // alive until they land.
  const pending: Promise<unknown>[] = [];
  const track = (p: Promise<unknown>) =>
    pending.push(
      p.catch((e) => console.error('[chat] log failed', e instanceof Error ? e.name : e))
    );
  const streamDone = Promise.withResolvers<void>();
  request.signal.addEventListener('abort', () => streamDone.resolve());
  after(async () => {
    await streamDone.promise;
    await Promise.allSettled(pending);
  });

  const tools = buildTools({
    data: getSiteData(),
    siteSlug: SITE_SLUG,
    onToolCall: (entry) =>
      track(
        recordToolCall({
          requestId,
          userId: caller.userId,
          schemaVersion: TOOLS_SCHEMA_VERSION,
          ...entry,
        })
      ),
  });
  const [chat, guard] = await Promise.all([
    getModel('chat', { apiKey, keySource, system: GUIDE_SYSTEM_PROMPT, tools }),
    getModel('guard', { apiKey, keySource, system: GUARD_SYSTEM_PROMPT }),
  ]);

  const stream = createUIMessageStream<GuideUIMessage>({
    execute: async ({ writer }) => {
      writer.write({ type: 'start', messageMetadata: { keySource: chat.keySource } });
      writer.write({ type: 'data-guard', id: 'guard', data: { status: 'checking' } });

      const screened = await screenQuestion(question, guard, request.signal);
      if (screened.usage) {
        track(
          recordUsage(caller, {
            requestId,
            kind: 'guard',
            role: 'guard',
            keySource: guard.keySource,
            model: modelLabel('guard', local),
            inputTokens: screened.usage.inputTokens,
            outputTokens: screened.usage.outputTokens,
          })
        );
      }

      if (screened.result.verdict !== 'allow') {
        writer.write({ type: 'data-guard', id: 'guard', data: { status: 'declined' } });
        const id = 'guard-reply';
        writer.write({ type: 'text-start', id });
        writer.write({ type: 'text-delta', id, delta: GUARD_REPLIES[screened.result.verdict] });
        writer.write({ type: 'text-end', id });
        writer.write({ type: 'finish' });
        track(recordChatTokens(admission.usageId, { inputTokens: 0, outputTokens: 0 }));
        streamDone.resolve();
        return;
      }
      writer.write({
        type: 'data-guard',
        id: 'guard',
        data: { status: screened.failedOpen ? 'skipped' : 'passed' },
      });

      const result = streamText({
        model: chat.model,
        ...chat.callOptions,
        messages: await convertToModelMessages(messages),
        // The local provider ignores AI SDK tools: it gets them as MCP tools instead.
        ...(local ? {} : { tools, stopWhen: isStepCount(MAX_STEPS) }),
        abortSignal: request.signal,
        onEnd: ({ totalUsage }) => {
          track(recordChatTokens(admission.usageId, totalUsage));
          streamDone.resolve();
        },
        onError: () => streamDone.resolve(),
      });
      writer.merge(toUIMessageStream({ stream: result.stream, sendStart: false }));
    },
    onError: (error) => {
      streamDone.resolve();
      return publicError(error);
    },
  });

  return createUIMessageStreamResponse({ stream });
}
