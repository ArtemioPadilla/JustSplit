import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { safeNext } from '@/lib/href';
import { signInWithCyberEco } from '@/stores/auth';
import {
  clearSignedOut,
  markAutoSignInAttempt,
  shouldAutoSignIn,
} from '@/lib/cybereco-auto-signin';

/**
 * Sign-in and sign-up on the hub backend (ADR 0034 §10): the account lives at CyberEco, so JustSplit shows
 * one button that goes there and comes back to where the person was going.
 *
 * On sign-in it goes there by itself when it may (`shouldAutoSignIn`): a person already signed in at
 * cybere.co comes back signed in without a click. Right after signing out, or if an automatic try
 * just ran, it waits for the button instead.
 */
export default function CyberEcoSignIn({
  heading,
  intent,
}: {
  heading: string;
  intent: 'signin' | 'signup';
}) {
  const [state, setState] = useState<'idle' | 'redirecting' | 'error'>('idle');
  const started = useRef(false);

  async function go(automatic = false) {
    setState('redirecting');
    if (automatic) markAutoSignInAttempt();
    else clearSignedOut();
    try {
      const next =
        typeof location === 'undefined'
          ? '/'
          : safeNext(new URLSearchParams(location.search).get('next'));
      await signInWithCyberEco(next);
    } catch {
      setState('error');
    }
  }

  useEffect(() => {
    // Strict-mode / remount safety: one automatic try per page load.
    if (started.current || intent !== 'signin' || !shouldAutoSignIn()) return;
    started.current = true;
    void go(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once on mount
  }, []);

  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-foreground">{heading}</h1>
      <p className="text-sm text-muted-foreground">
        {intent === 'signup'
          ? 'JustSplit accounts are CyberEco accounts. Create yours at CyberEco and you will come back here.'
          : 'JustSplit uses your CyberEco account. You will sign in at CyberEco and come back here.'}
      </p>
      <Button
        type="button"
        className="w-full"
        onClick={() => void go()}
        disabled={state === 'redirecting'}
      >
        {state === 'redirecting' ? 'Opening CyberEco…' : 'Continue with CyberEco'}
      </Button>
      {state === 'error' && (
        <p role="alert" className="text-sm text-destructive">
          CyberEco could not be reached. Check your connection and try again.
        </p>
      )}
    </div>
  );
}
