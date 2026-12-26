import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { safeNext } from '@/lib/href';
import { signInWithCyberEco } from '@/stores/auth';

/**
 * Sign-in and sign-up on the hub backend (ADR 0034 §10): the account lives at CyberEco, so JustSplit shows
 * one button that goes there and comes back to where the person was going.
 */
export default function CyberEcoSignIn({
  heading,
  intent,
}: {
  heading: string;
  intent: 'signin' | 'signup';
}) {
  const [state, setState] = useState<'idle' | 'redirecting' | 'error'>('idle');

  async function go() {
    setState('redirecting');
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
