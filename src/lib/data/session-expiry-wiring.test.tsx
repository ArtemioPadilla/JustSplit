// @vitest-environment jsdom
import * as React from 'react';
import { render, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

const { reportIfSessionExpired } = vi.hoisted(() => ({ reportIfSessionExpired: vi.fn() }));
vi.mock('@/lib/session-expiry', () => ({ reportIfSessionExpired }));

const { callbacks } = vi.hoisted(() => ({
  callbacks: [] as Array<(rows: unknown[], error?: unknown) => void>,
}));
vi.mock('@/lib/data/adapter', () => ({
  storageAdapter: {
    subscribeToQuery: (_c: string, _f: unknown, cb: (rows: unknown[], error?: unknown) => void) => {
      callbacks.push(cb);
      return () => {};
    },
  },
}));

const { createQueryClient } = await import('@/lib/queryClient');
const { useLiveQuery } = await import('./hooks/useLiveQuery');

describe('expired-session reporting is central (plan B21b)', () => {
  it('a failed mutation is reported once, whichever form raised it', async () => {
    const client = createQueryClient();
    const error = new Error('createDocument failed: JWT expired');
    await client
      .getMutationCache()
      .build(client, {
        mutationFn: async () => {
          throw error;
        },
      })
      .execute(undefined)
      .catch(() => {});
    expect(reportIfSessionExpired).toHaveBeenCalledWith(error);
  });

  it('a failed query is reported', async () => {
    const client = createQueryClient();
    const error = new Error('JWT expired');
    await client
      .fetchQuery({
        queryKey: ['x'],
        queryFn: async () => {
          throw error;
        },
        retry: false,
      })
      .catch(() => {});
    expect(reportIfSessionExpired).toHaveBeenCalledWith(error);
  });

  it('a live-query subscription failure is reported', async () => {
    reportIfSessionExpired.mockClear();
    const client = createQueryClient();
    function Probe() {
      useLiveQuery(['expenses', 'u1'], 'expenses', [], {});
      return null;
    }
    render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(callbacks.length).toBeGreaterThan(0));
    const error = new Error('JWT expired');
    callbacks[0]!([], error);
    await waitFor(() => expect(reportIfSessionExpired).toHaveBeenCalledWith(error));
  });
});
