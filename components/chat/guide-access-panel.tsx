'use client';

import Link from 'next/link';

import { buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import type { GuideAccess } from './use-guide-access';

/** How to get access to the guide: sign in, add a key, or a guest pass. */
export function GuideAccessPanel({
  access,
  signedIn,
  localModel,
  apiKey,
  onKey,
  guestActive,
  onLeaveGuest,
  signInHref,
}: {
  access: GuideAccess;
  signedIn: boolean;
  localModel: boolean;
  apiKey: string;
  onKey: (key: string) => void;
  guestActive: boolean;
  onLeaveGuest: () => void;
  signInHref: string;
}) {
  if (access.state === 'checking') {
    return <p className="text-muted-foreground">Checking how you can ask…</p>;
  }

  if (!signedIn) {
    return (
      <div className="grid gap-3">
        <p>
          {guestActive
            ? 'You’re using a guest pass. Sign in to ask with your own Anthropic API key instead.'
            : 'Sign in to ask the guide. You’ll use your own Anthropic API key, kept in this browser tab. If someone sent you a guest link, open it to ask without a key.'}
        </p>
        <Link href={signInHref} className={buttonVariants({ className: 'h-11 w-fit px-5' })}>
          Sign in
        </Link>
      </div>
    );
  }

  if (localModel) {
    return <p className="text-muted-foreground">Signed in. The local model needs no key.</p>;
  }

  return (
    <div className="grid gap-2">
      <Label htmlFor="anthropic-key">Your Anthropic API key</Label>
      <Input
        id="anthropic-key"
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder="sk-ant-…"
        value={apiKey}
        onChange={(e) => onKey(e.currentTarget.value.trim())}
        className="h-11"
      />
      <p className="text-xs text-muted-foreground">
        Kept in this browser tab only and sent with each question. Usage bills to your key.
        {apiKey && !apiKey.startsWith('sk-ant-') ? ' Anthropic keys start with sk-ant-.' : ''}
      </p>
      {guestActive ? (
        <button
          type="button"
          onClick={onLeaveGuest}
          className="min-h-11 w-fit text-left text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          Stop using the guest pass in this browser
        </button>
      ) : null}
    </div>
  );
}
