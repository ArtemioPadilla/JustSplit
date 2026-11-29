// @vitest-environment jsdom
import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ErrorBoundary from './ErrorBoundary';

let shouldThrow: Error | null = null;
function Bomb() {
  if (shouldThrow) throw shouldThrow;
  return <p>fine</p>;
}

/**
 * B21e behaviour contract: a failed lazy chunk and any other render crash both
 * end in plain English with a way out, never the raw error text.
 */
describe('ErrorBoundary default fallback (B21e)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // A recent auto-reload is on record, so the boundary must show its UI instead of reloading.
    sessionStorage.setItem('chunk-recovery.reloaded-at', String(Date.now()));
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    shouldThrow = null;
    sessionStorage.clear();
  });

  it('a failed chunk shows "app was updated" copy with a Reload button, not the raw error', () => {
    shouldThrow = new TypeError(
      'Failed to fetch dynamically imported module: http://x/_astro/ExpenseDetailView.js',
    );
    render(
      <ErrorBoundary name="Route">
        <Bomb />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      /app was updated or the connection dropped/i,
    );
    expect(screen.getByRole('button', { name: /reload/i })).toBeInTheDocument();
    expect(screen.getByRole('alert')).not.toHaveTextContent(/dynamically imported/i);
  });

  it('any other crash shows friendly copy, hides the raw error, and Try again recovers', async () => {
    shouldThrow = new Error('Cannot read properties of undefined (reading x)');
    render(
      <ErrorBoundary name="Island">
        <Bomb />
      </ErrorBoundary>,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/something went wrong/i);
    expect(alert).not.toHaveTextContent(/cannot read properties/i);

    shouldThrow = null;
    await userEvent.setup().click(screen.getByRole('button', { name: /try again/i }));
    expect(screen.getByText('fine')).toBeInTheDocument();
  });
});
