// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SlowLoadHint from './SlowLoadHint';

/** B21e: an unbounded skeleton gets an honest "taking longer" hint with a Retry after a while. */
describe('SlowLoadHint (B21e)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('says nothing at first, then offers a Retry once loading drags on', () => {
    render(<SlowLoadHint />);
    expect(screen.queryByText(/taking longer/i)).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(8_100);
    });
    expect(screen.getByText(/taking longer than usual/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('clears its timer on unmount', () => {
    const view = render(<SlowLoadHint />);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
