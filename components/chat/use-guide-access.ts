'use client';

import { useCallback, useEffect, useState } from 'react';

import { authClient } from '@/lib/auth/client';

const KEY_STORAGE = 'stone-and-star:anthropic-key';

export const API_KEY_HEADER = 'x-anthropic-key';

export function readStoredKey() {
  try {
    return sessionStorage.getItem(KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

export interface GuestStatus {
  active: boolean;
  label?: string;
  expiresAt?: string;
  remainingRequests?: number;
  remainingTokens?: number;
}

async function fetchGuestStatus(): Promise<GuestStatus> {
  try {
    const r = await fetch('/api/guest', { cache: 'no-store' });
    return r.ok ? ((await r.json()) as GuestStatus) : { active: false };
  } catch {
    return { active: false };
  }
}

export type GuideAccess =
  | { state: 'checking' }
  | { state: 'signed-out' }
  | { state: 'needs-key' }
  | { state: 'ready'; via: 'key' | 'local' | 'guest' };

/**
 * Whether this visitor can ask the guide, mirroring the chat route: a signed-in
 * visitor with their own key (or the local model in development), or a guest pass.
 * The key lives in this tab's sessionStorage only.
 */
export function useGuideAccess(localModel: boolean) {
  const { data: session, isPending } = authClient.useSession();
  const [apiKey, setApiKey] = useState(readStoredKey);
  const [guest, setGuest] = useState<GuestStatus | null>(null);

  const refreshGuest = useCallback(async () => setGuest(await fetchGuestStatus()), []);

  useEffect(() => {
    let cancelled = false;
    void fetchGuestStatus().then((g) => !cancelled && setGuest(g));
    return () => {
      cancelled = true;
    };
  }, []);

  const saveKey = useCallback((value: string) => {
    setApiKey(value);
    try {
      if (value) sessionStorage.setItem(KEY_STORAGE, value);
      else sessionStorage.removeItem(KEY_STORAGE);
    } catch {
      // Storage blocked: the key still works for this page view via state.
    }
  }, []);

  const leaveGuest = useCallback(async () => {
    await fetch('/api/guest', { method: 'DELETE' }).catch(() => undefined);
    setGuest({ active: false });
  }, []);

  const signedIn = Boolean(session?.user);
  const hasKey = apiKey.startsWith('sk-ant-');
  let access: GuideAccess;
  if (isPending || guest === null) access = { state: 'checking' };
  else if (signedIn && localModel) access = { state: 'ready', via: 'local' };
  else if (signedIn && hasKey) access = { state: 'ready', via: 'key' };
  else if (guest.active) access = { state: 'ready', via: 'guest' };
  else access = signedIn ? { state: 'needs-key' } : { state: 'signed-out' };

  return { access, signedIn, apiKey, saveKey, guest, refreshGuest, leaveGuest };
}
