// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Toaster, toast } from './toast';

/**
 * Pre-launch polish (B21s): axe `aria-hidden-focus`. Base UI's `Toast.Close` sets `aria-hidden` while the
 * viewport is collapsed, yet the button stays in the tab order, so a keyboard user can land on a control the
 * accessibility tree says is not there (and a screen reader user cannot find the dismiss button at all). The
 * dismiss button is a real, labelled control: it is never hidden from assistive technology while focusable.
 */
function focusableHiddenFrom(root: ParentNode): string[] {
  const focusable = root.querySelectorAll<HTMLElement>('button, [tabindex]:not([tabindex="-1"])');
  return Array.from(focusable)
    .filter((element) => element.closest('[aria-hidden="true"]') !== null)
    .map((element) => element.getAttribute('aria-label') ?? element.className);
}

describe('the toast dismiss button', () => {
  it('is never aria-hidden while it can take focus (plain toast)', async () => {
    render(<Toaster />);
    act(() => {
      toast({ title: 'Saved' });
    });
    await screen.findByText('Saved');
    const close = screen.getByRole('button', { name: 'Dismiss notification' });
    expect(close).not.toHaveAttribute('aria-hidden', 'true');
    expect(focusableHiddenFrom(document.body)).toEqual([]);
  });
});
