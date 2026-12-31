// @vitest-environment jsdom
import * as React from 'react';
import { render, cleanup, waitFor, act } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Plan B21f. Behaviour contract: a detail page that stays open catches up when the
 * tab regains focus or the connection returns (the app-wide default is no refetch
 * on focus, and the detail queries are not live).
 */
const get = vi.fn(async (id: string) => ({ id, name: 'x' }));
vi.mock('../repos/expenses', () => ({ get }));
vi.mock('../repos/groups', () => ({ get }));
vi.mock('../repos/events', () => ({ get }));

const { useExpense } = await import('./useExpense');
const { useGroup } = await import('./useGroup');
const { useEvent } = await import('./useEvent');

afterEach(() => {
  cleanup();
  get.mockClear();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

describe.each([
  ['useExpense', useExpense],
  ['useGroup', useGroup],
  ['useEvent', useEvent],
])('%s', (_name, hook) => {
  function Probe() {
    hook('id1');
    return null;
  }
  // Same defaults as the app's client: a long staleTime and no refetch on focus.
  function mount() {
    const client = new QueryClient({
      defaultOptions: {
        queries: { staleTime: 5 * 60_000, refetchOnWindowFocus: false, retry: false },
      },
    });
    render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );
  }

  it('refetches when the tab regains focus', async () => {
    mount();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it('refetches when the connection returns', async () => {
    mount();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    act(() => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });
});
