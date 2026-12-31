import type {
  BatchOperation,
  BatchResult,
  PaginatedResult,
  QueryFilter,
  StorageAdapter,
  Unsubscribe,
  WriteResult,
} from '@cyber-eco/types';
import type { HubStorageAdapter, HubStorageAdapterOptions } from './hub-storage-adapter';

/**
 * The hub adapter, loaded on first use (ADR 0034). `adapter.ts` builds its
 * adapters at module load and every page imports it, so the hub code stays in
 * a dynamic `import()` chunk instead of every page's static JS budget.
 */
export class LazyHubAdapter implements StorageAdapter {
  private impl: Promise<HubStorageAdapter> | null = null;

  constructor(private readonly options: HubStorageAdapterOptions) {}

  private get(): Promise<HubStorageAdapter> {
    this.impl ??= import('./hub-storage-adapter').then(
      ({ HubStorageAdapter }) => new HubStorageAdapter(this.options),
    );
    return this.impl;
  }

  async getDocument<T>(collection: string, id: string): Promise<T | null> {
    return (await this.get()).getDocument<T>(collection, id);
  }
  async setDocument<T>(collection: string, id: string, data: T): Promise<WriteResult> {
    return (await this.get()).setDocument(collection, id, data);
  }
  async updateDocument(
    collection: string,
    id: string,
    data: Record<string, unknown>,
  ): Promise<WriteResult> {
    return (await this.get()).updateDocument(collection, id, data);
  }
  async deleteDocument(collection: string, id: string): Promise<WriteResult> {
    return (await this.get()).deleteDocument(collection, id);
  }
  async query<T>(collection: string, filters: QueryFilter[]): Promise<PaginatedResult<T>> {
    return (await this.get()).query<T>(collection, filters);
  }
  async batchWrite(operations: BatchOperation[]): Promise<BatchResult> {
    return (await this.get()).batchWrite(operations);
  }
  subscribe<T>(
    collection: string,
    id: string,
    callback: (data: T | null, error?: unknown) => void,
  ): Unsubscribe {
    return this.later(
      (a) => a.subscribe<T>(collection, id, callback),
      (e) => callback(null, e),
    );
  }
  subscribeToQuery<T>(
    collection: string,
    filters: QueryFilter[],
    callback: (data: T[], error?: unknown) => void,
  ): Unsubscribe {
    return this.later(
      (a) => a.subscribeToQuery<T>(collection, filters, callback),
      (e) => callback([], e),
    );
  }
  async createInvite(
    groupDocId: string,
    expiresInDays: number,
  ): Promise<{ inviteId: string; token: string; expiresAt: string }> {
    return (await this.get()).createInvite(groupDocId, expiresInDays);
  }
  async joinWithToken(
    token: string,
    label: string,
  ): Promise<{ groupId: string; groupName: string } | null> {
    return (await this.get()).joinWithToken(token, label);
  }
  serverTimestamp(): unknown {
    return undefined;
  }
  generateId(): string {
    return crypto.randomUUID();
  }

  private later(
    start: (a: HubStorageAdapter) => Unsubscribe,
    fail: (e: unknown) => void,
  ): Unsubscribe {
    let stop: Unsubscribe | null = null;
    let cancelled = false;
    this.get().then(
      (a) => {
        if (!cancelled) stop = start(a);
      },
      (e: unknown) => {
        if (!cancelled) fail(e);
      },
    );
    return () => {
      cancelled = true;
      stop?.();
    };
  }
}
