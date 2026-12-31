import type {
  BatchOperation,
  BatchResult,
  PaginatedResult,
  QueryFilter,
  StorageAdapter,
  Unsubscribe,
  WriteResult,
} from '@cyber-eco/types';
import type {
  GroupConsent,
  GroupMember,
  GroupMembership,
  GroupRecord,
  GroupRefInput,
  GroupsClient,
} from '@cyber-eco/sdk/groups';

/**
 * JustSplit's data on CyberEco Hub groups (ADR 0034, plan "JustSplit on the
 * Hub"). A `StorageAdapter` over `@cyber-eco/sdk/groups`, so the repos, hooks
 * and pages stay as they are: only `src/lib/data/adapter.ts` picks it, when
 * `PUBLIC_JUSTSPLIT_BACKEND=hub`.
 *
 * What maps where:
 *   expense_groups  → a Hub group (name, currency, time zone; `settings` keeps
 *                     JustSplit's own id, type and description); members and
 *                     the `admin` role come from the group's members.
 *   expenses        → records of type `expense`: who paid (`payer`) and who
 *                     owes (`share`) are refs with amounts in minor units.
 *   settlements     → records of type `settlement`: refs `from` and `to`.
 *   events          → records of type `event`.
 * Anything else (friendships, profiles, receipts, invites, items that name
 * people) is not on the Hub yet and throws `HubUnsupportedError`.
 *
 * Who is who: the Hub names people by a member id that is different in every
 * group, on purpose (no linking across groups). The signed-in person's own
 * member id in each group is shown to the app as `selfId()`, the same id the
 * rest of JustSplit uses for the current user; everyone else keeps their
 * per-group member id. Writes translate back.
 *
 * Ids: JustSplit makes its ids before writing (a retry reuses them), the Hub
 * makes its own. The JustSplit id is kept in the record (`clientId`) or the
 * group's settings, and is the id the app sees; it is also the record's
 * idempotency key, so a retried create never writes twice.
 *
 * Deleting: Hub records are never deleted. Deleting an expense, settlement or
 * event writes a new version with `voided: true`; voided records are hidden.
 * Deleting a group leaves it (it ends when its last member leaves).
 */

export class HubUnsupportedError extends Error {
  constructor(what: string) {
    super(`Not available on CyberEco groups yet: ${what}`);
    this.name = 'HubUnsupportedError';
  }
}

export interface HubStorageAdapterOptions {
  /** The groups client of the signed-in CyberEco account. */
  client: () => Promise<GroupsClient>;
  /** The current user's id as the rest of the app knows it; null when signed out. */
  selfId: () => string | null;
  /** The groups notice a member accepts when creating or joining a group; null until it exists. */
  consent: GroupConsent | null;
  /** IANA time zone for new groups (default: the browser's). */
  timeZone?: () => string;
  /** How often live queries look again, in ms (default 15 s). */
  pollMs?: number;
  /** How long a loaded snapshot is reused, in ms (default 2 s). */
  maxAgeMs?: number;
}

const COLLECTIONS = ['expense_groups', 'expenses', 'settlements', 'events'] as const;
type Collection = (typeof COLLECTIONS)[number];
const TYPE_OF: Record<Exclude<Collection, 'expense_groups'>, string> = {
  expenses: 'expense',
  settlements: 'settlement',
  events: 'event',
};

type Doc = Record<string, unknown> & { id: string };

interface GroupState {
  membership: GroupMembership;
  members: GroupMember[];
  records: GroupRecord<Record<string, unknown>>[];
  docId: string;
}

interface Snapshot {
  at: number;
  groups: GroupState[];
  docs: Record<Collection, Doc[]>;
  /** doc id → where it lives on the Hub. */
  where: Map<
    string,
    { collection: Collection; group: GroupState; record?: GroupRecord<Record<string, unknown>> }
  >;
}

// ---------------------------------------------------------------------------
// Money: JustSplit keeps decimal amounts, the Hub integer minor units.
// ---------------------------------------------------------------------------

export function currencyExponent(code: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** 12.5 USD → 1250. Throws instead of rounding a value the currency cannot hold. */
export function toMinor(amount: number, currency: string): number {
  const factor = 10 ** currencyExponent(currency);
  const minor = Math.round(amount * factor);
  if (!Number.isFinite(amount) || amount < 0 || Math.abs(amount * factor - minor) > 1e-6) {
    throw new RangeError(`amount ${amount} has more decimals than ${currency} allows`);
  }
  return minor;
}

export function fromMinor(minor: number | null | undefined, currency: string): number {
  return (minor ?? 0) / 10 ** currencyExponent(currency);
}

// ---------------------------------------------------------------------------

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

function matches(doc: Doc, filters: QueryFilter[]): boolean {
  return filters.every((f) => {
    const v = doc[f.field];
    switch (f.operator) {
      case '==':
        return (v ?? null) === (f.value ?? null);
      case '!=':
        return (v ?? null) !== (f.value ?? null);
      case 'array-contains':
        return Array.isArray(v) && v.includes(f.value);
      case 'in':
        return Array.isArray(f.value) && f.value.includes(v);
      default:
        throw new HubUnsupportedError(`query operator ${String(f.operator)}`);
    }
  });
}

/** Keys a repo writes that the Hub keeps for itself or JustSplit computes. */
const COMPUTED = new Set([
  'id',
  'createdAt',
  'updatedAt',
  'createdBy',
  'memberIds',
  'groupId',
  'members',
  'adminIds',
  'totalExpenses',
]);

export class HubStorageAdapter implements StorageAdapter {
  private snapshot: Snapshot | null = null;
  private loading: Promise<Snapshot> | null = null;

  constructor(private readonly options: HubStorageAdapterOptions) {}

  // -- identity -------------------------------------------------------------

  private self(): string {
    const id = this.options.selfId();
    if (!id) throw new Error('hub adapter: no signed-in user');
    return id;
  }

  private toAppId(g: GroupState, memberId: string | null | undefined): string {
    if (!memberId) return 'ex-member';
    return memberId === g.membership.memberId ? this.self() : memberId;
  }

  private toMemberId(g: GroupState, appId: string): string {
    const memberId = appId === this.self() ? g.membership.memberId : appId;
    if (!g.members.some((m) => m.memberId === memberId)) {
      throw new HubUnsupportedError('naming someone who is not a member of the group');
    }
    return memberId;
  }

  // -- loading --------------------------------------------------------------

  private invalidate(): void {
    this.snapshot = null;
  }

  private async load(fresh = false): Promise<Snapshot> {
    const maxAge = this.options.maxAgeMs ?? 2000;
    if (!fresh && this.snapshot && Date.now() - this.snapshot.at < maxAge) return this.snapshot;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const client = await this.options.client();
      const groups: GroupState[] = [];
      for (const membership of await client.list()) {
        const handle = client.group(membership.id);
        const members = await handle.members();
        const records: GroupRecord<Record<string, unknown>>[] = [];
        for (const type of Object.values(TYPE_OF)) {
          let after: string | undefined;
          do {
            const page = await handle.records<Record<string, unknown>>(type, { after, limit: 200 });
            records.push(...page.data);
            after = page.next ?? undefined;
          } while (after);
        }
        groups.push({
          membership,
          members,
          records,
          docId: str(membership.settings?.clientId) ?? membership.id,
        });
      }
      const snap = this.build(groups);
      this.snapshot = snap;
      return snap;
    })().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private build(groups: GroupState[]): Snapshot {
    const docs: Record<Collection, Doc[]> = {
      expense_groups: [],
      expenses: [],
      settlements: [],
      events: [],
    };
    const where: Snapshot['where'] = new Map();
    for (const g of groups) {
      const groupDoc = this.groupDoc(g);
      docs.expense_groups.push(groupDoc);
      where.set(groupDoc.id, { collection: 'expense_groups', group: g });
      const eventDocId = new Map<string, string>();
      for (const r of g.records)
        if (r.type === 'event') eventDocId.set(r.id, str(r.data.clientId) ?? r.id);
      for (const r of g.records) {
        if (r.data.voided === true) continue;
        const collection = (Object.keys(TYPE_OF) as Array<keyof typeof TYPE_OF>).find(
          (c) => TYPE_OF[c] === r.type,
        );
        if (!collection) continue;
        const doc = this.recordDoc(g, groupDoc, r, eventDocId);
        docs[collection].push(doc);
        where.set(doc.id, { collection, group: g, record: r });
      }
    }
    return { at: Date.now(), groups, docs, where };
  }

  private groupDoc(g: GroupState): Doc {
    const active = g.members.filter((m) => m.state === 'active');
    const memberIds = active.map((m) => this.toAppId(g, m.memberId));
    const adminIds = active
      .filter((m) => m.roles.includes('admin'))
      .map((m) => this.toAppId(g, m.memberId));
    const settings = (g.membership.settings ?? {}) as Record<string, unknown>;
    const first = [...active].sort((a, b) => a.joinedAt.localeCompare(b.joinedAt))[0];
    return {
      id: g.docId,
      name: g.membership.name,
      description: str(settings.description) ?? null,
      type: str(settings.type) ?? 'friends',
      currency: g.membership.currency,
      members: active.map((m) => ({
        userId: this.toAppId(g, m.memberId),
        displayName: m.label,
        role: m.roles.includes('admin') ? 'admin' : 'member',
        joinedAt: m.joinedAt,
      })),
      settings: (settings.app as Record<string, unknown> | undefined) ?? {},
      totalExpenses: 0,
      memberIds,
      adminIds,
      createdBy: first ? this.toAppId(g, first.memberId) : this.self(),
      createdAt: g.membership.createdAt,
      updatedAt: g.membership.updatedAt,
    };
  }

  private recordDoc(
    g: GroupState,
    groupDoc: Doc,
    r: GroupRecord<Record<string, unknown>>,
    eventDocId: Map<string, string>,
  ): Doc {
    const d = r.data;
    const currency = str(d.currency) ?? g.membership.currency;
    const refs = (role: string) => r.refs.filter((x) => x.role === role);
    const id = str(d.clientId) ?? r.id;
    const eventId = str(d.eventId) ? (eventDocId.get(d.eventId as string) ?? null) : null;
    const base = {
      id,
      groupId: groupDoc.id,
      createdBy: this.toAppId(g, r.author.memberId),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
    if (r.type === 'expense') {
      const payer = refs('payer')[0];
      const splits = refs('share').map((s) => ({
        userId: this.toAppId(g, s.member.memberId),
        amount: fromMinor(s.amount, currency),
      }));
      const paidBy = this.toAppId(g, payer?.member.memberId);
      return {
        ...base,
        description: str(d.description) ?? '',
        amount: fromMinor(payer?.amount, currency),
        currency,
        paidBy,
        splitType: str(d.splitType) ?? 'exact',
        splits,
        date: str(d.date) ?? r.createdAt.slice(0, 10),
        category: str(d.category) ?? null,
        tags: Array.isArray(d.tags) ? d.tags : [],
        notes: str(d.notes) ?? null,
        images: [],
        memberIds: [...new Set([paidBy, ...splits.map((s) => s.userId)])],
        eventId,
        settledAt: str(d.settledAt) ?? null,
      };
    }
    if (r.type === 'settlement') {
      const from = refs('from')[0];
      const to = refs('to')[0];
      const fromUserId = this.toAppId(g, from?.member.memberId);
      const toUserId = this.toAppId(g, to?.member.memberId);
      return {
        ...base,
        fromUserId,
        toUserId,
        amount: fromMinor(from?.amount, currency),
        currency,
        date: str(d.date) ?? r.createdAt.slice(0, 10),
        method: str(d.method) ?? null,
        notes: str(d.notes) ?? null,
        eventId,
        memberIds: [fromUserId, toUserId],
      };
    }
    return {
      ...base,
      name: str(d.name) ?? '',
      description: str(d.description) ?? null,
      date: str(d.date) ?? null,
      startDate: str(d.startDate) ?? null,
      endDate: str(d.endDate) ?? null,
      location: str(d.location) ?? null,
      preferredCurrency: str(d.preferredCurrency) ?? null,
      kind: str(d.kind) ?? 'event',
      memberIds: groupDoc.memberIds,
    };
  }

  // -- writes ---------------------------------------------------------------

  /** Never a made-up notice: without the real one, nobody may be put in a group. */
  private consent(): GroupConsent {
    if (!this.options.consent)
      throw new HubUnsupportedError('creating a group before the groups notice exists');
    return this.options.consent;
  }

  private supported(collection: string): Collection {
    if (!(COLLECTIONS as readonly string[]).includes(collection))
      throw new HubUnsupportedError(collection);
    return collection as Collection;
  }

  /** The Hub record (data and refs) a JustSplit row becomes. */
  private recordPayload(
    collection: Exclude<Collection, 'expense_groups'>,
    g: GroupState,
    id: string,
    row: Record<string, unknown>,
    snap: Snapshot,
  ): { data: Record<string, unknown>; refs: GroupRefInput[] } {
    const currency = str(row.currency) ?? g.membership.currency;
    const data: Record<string, unknown> = { clientId: id };
    for (const [k, v] of Object.entries(row)) {
      if (COMPUTED.has(k) || v === undefined || v === null) continue;
      data[k] = v;
    }
    const eventDocId = str(row.eventId);
    if (eventDocId) {
      const ev = snap.where.get(eventDocId);
      if (!ev?.record || ev.group !== g) throw new HubUnsupportedError('an event of another group');
      data.eventId = ev.record.id;
    } else delete data.eventId;
    if (collection === 'expenses') {
      if (Array.isArray(row.items) && row.items.length)
        throw new HubUnsupportedError('itemized expenses');
      if (Array.isArray(row.images) && row.images.length) throw new HubUnsupportedError('receipts');
      for (const k of ['amount', 'paidBy', 'splits', 'images', 'items', 'itemExtras'])
        delete data[k];
      const splits = (row.splits as Array<{ userId: string; amount: number }>) ?? [];
      return {
        data,
        refs: [
          {
            role: 'payer',
            memberId: this.toMemberId(g, row.paidBy as string),
            amount: toMinor(row.amount as number, currency),
          },
          ...splits.map((s) => ({
            role: 'share',
            memberId: this.toMemberId(g, s.userId),
            amount: toMinor(s.amount, currency),
          })),
        ],
      };
    }
    if (collection === 'settlements') {
      for (const k of ['amount', 'fromUserId', 'toUserId']) delete data[k];
      const amount = toMinor(row.amount as number, currency);
      return {
        data,
        refs: [
          { role: 'from', memberId: this.toMemberId(g, row.fromUserId as string), amount },
          { role: 'to', memberId: this.toMemberId(g, row.toUserId as string), amount },
        ],
      };
    }
    return { data, refs: [] };
  }

  private groupOf(snap: Snapshot, groupDocId: unknown): GroupState {
    const id = str(groupDocId);
    if (!id) throw new HubUnsupportedError('rows without a group');
    const found = snap.where.get(id);
    if (!found || found.collection !== 'expense_groups')
      throw new Error(`hub adapter: group ${id} not found`);
    return found.group;
  }

  private stripUndefined(value: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));
  }

  async setDocument<T>(collection: string, id: string, data: T): Promise<WriteResult> {
    const c = this.supported(collection);
    const row = data as Record<string, unknown>;
    const client = await this.options.client();
    const snap = await this.load(true);
    if (snap.where.has(id)) {
      // An upsert of a row that exists (a retry whose first answer was lost): write it as an update.
      return this.updateDocument(collection, id, row);
    }
    if (c === 'expense_groups') {
      const me = (row.members as Array<{ userId: string; displayName: string }> | undefined)?.find(
        (m) => m.userId === this.self(),
      );
      const created = await client.create({
        name: String(row.name ?? '').trim(),
        currency: String(row.currency),
        timeZone: this.options.timeZone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        settings: this.stripUndefined({
          clientId: id,
          type: str(row.type),
          description: str(row.description),
        }),
        label: me?.displayName?.trim() || 'Yo',
        consent: this.consent(),
      });
      if (Array.isArray(row.adminIds) && row.adminIds.includes(this.self())) {
        await client
          .group(created.group.id)
          .openRole(created.memberId, 'admin', { startsOn: created.group.createdAt.slice(0, 10) });
      }
      this.invalidate();
      return { id, success: true };
    }
    const g = this.groupOf(snap, row.groupId);
    const { data: payload, refs } = this.recordPayload(c, g, id, row, snap);
    await client
      .group(g.membership.id)
      .createRecord(TYPE_OF[c], payload, { idempotencyKey: id, refs, level: 'group' });
    this.invalidate();
    return { id, success: true };
  }

  async updateDocument(
    collection: string,
    id: string,
    patch: Record<string, unknown>,
  ): Promise<WriteResult> {
    const c = this.supported(collection);
    const client = await this.options.client();
    const snap = await this.load(true);
    const found = snap.where.get(id);
    if (!found || found.collection !== c) return { id, success: false };
    const current = snap.docs[c].find((d) => d.id === id)!;
    if (c === 'expense_groups') {
      const g = found.group;
      const handle = client.group(g.membership.id);
      const settings = { ...(g.membership.settings ?? {}) } as Record<string, unknown>;
      if ('type' in patch) settings.type = patch.type;
      if ('description' in patch) settings.description = patch.description ?? undefined;
      if ('name' in patch || 'currency' in patch || 'type' in patch || 'description' in patch) {
        await handle.update(
          this.stripUndefined({
            name: str(patch.name),
            currency: str(patch.currency),
            settings: this.stripUndefined(settings),
          }),
          { ifMatch: g.membership.version },
        );
      }
      if (Array.isArray(patch.memberIds)) {
        const removed = (current.memberIds as string[]).filter(
          (m) => !(patch.memberIds as string[]).includes(m),
        );
        const added = (patch.memberIds as string[]).filter(
          (m) => !(current.memberIds as string[]).includes(m),
        );
        if (added.length) throw new HubUnsupportedError('adding members without an invite');
        if (removed.length && !(removed.length === 1 && removed[0] === this.self()))
          throw new HubUnsupportedError('removing other members');
        if (removed.length) await handle.leave();
      }
      if (Array.isArray(patch.adminIds)) {
        for (const appId of patch.adminIds as string[]) {
          if ((current.adminIds as string[]).includes(appId)) continue;
          await handle.openRole(this.toMemberId(g, appId), 'admin', {
            startsOn: new Date().toISOString().slice(0, 10),
          });
        }
        if ((current.adminIds as string[]).some((a) => !(patch.adminIds as string[]).includes(a))) {
          throw new HubUnsupportedError('removing an admin');
        }
      }
      this.invalidate();
      return { id, success: true };
    }
    const g = found.group;
    const merged = { ...current, ...patch };
    const { data, refs } = this.recordPayload(c, g, id, merged, snap);
    await client
      .group(g.membership.id)
      .writeRecord(found.record!.id, data, { ifMatch: found.record!.version, refs });
    this.invalidate();
    return { id, success: true };
  }

  async deleteDocument(collection: string, id: string): Promise<WriteResult> {
    const c = this.supported(collection);
    const client = await this.options.client();
    const snap = await this.load(true);
    const found = snap.where.get(id);
    if (!found || found.collection !== c) return { id, success: false };
    if (c === 'expense_groups') {
      await client.group(found.group.membership.id).leave();
    } else {
      const r = found.record!;
      await client
        .group(found.group.membership.id)
        .writeRecord(r.id, { ...r.data, voided: true }, { ifMatch: r.version });
    }
    this.invalidate();
    return { id, success: true };
  }

  async batchWrite(operations: BatchOperation[]): Promise<BatchResult> {
    const errors: Array<{ index: number; error: string }> = [];
    for (const [index, op] of operations.entries()) {
      try {
        const res =
          op.type === 'set'
            ? await this.setDocument(op.collection, op.id, op.data ?? {})
            : op.type === 'update'
              ? await this.updateDocument(op.collection, op.id, op.data ?? {})
              : await this.deleteDocument(op.collection, op.id);
        if (!res.success) errors.push({ index, error: 'not found' });
      } catch (e) {
        errors.push({ index, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return {
      success: errors.length === 0,
      count: operations.length - errors.length,
      ...(errors.length ? { errors } : {}),
    };
  }

  // -- invites (not part of StorageAdapter) ---------------------------------

  /** A single-use hub invite to one group, valid 1 to 7 days (the hub's limits). */
  async createInvite(
    groupDocId: string,
    expiresInDays: number,
  ): Promise<{ inviteId: string; token: string; expiresAt: string }> {
    const snap = await this.load(true);
    const g = this.groupOf(snap, groupDocId);
    const client = await this.options.client();
    const days = Math.min(7, Math.max(1, Math.round(expiresInDays)));
    return client.group(g.membership.id).invite({ expiresInDays: days });
  }

  /** Joins with an invite token; `null` when the hub says it is unknown, used or expired. */
  async joinWithToken(
    token: string,
    label: string,
  ): Promise<{ groupId: string; groupName: string } | null> {
    const client = await this.options.client();
    let joined: { groupId: string };
    try {
      joined = await client.join({
        token,
        label: label.trim().slice(0, 80) || 'Miembro',
        consent: this.consent(),
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'not_found') return null;
      throw e;
    }
    const snap = await this.load(true);
    const g = snap.groups.find((x) => x.membership.id === joined.groupId);
    return { groupId: g?.docId ?? joined.groupId, groupName: g?.membership.name ?? '' };
  }

  // -- reads ----------------------------------------------------------------

  async getDocument<T>(collection: string, id: string): Promise<T | null> {
    const c = this.supported(collection);
    const snap = await this.load();
    return (snap.docs[c].find((d) => d.id === id) as T | undefined) ?? null;
  }

  async query<T>(collection: string, filters: QueryFilter[]): Promise<PaginatedResult<T>> {
    const c = this.supported(collection);
    const snap = await this.load();
    const data = snap.docs[c].filter((d) => matches(d, filters)) as T[];
    return { data, total: data.length, hasMore: false };
  }

  subscribe<T>(
    collection: string,
    id: string,
    callback: (data: T | null, error?: unknown) => void,
  ): Unsubscribe {
    return this.poll(() => this.getDocument<T>(collection, id), callback, null);
  }

  subscribeToQuery<T>(
    collection: string,
    filters: QueryFilter[],
    callback: (data: T[], error?: unknown) => void,
  ): Unsubscribe {
    return this.poll(
      async () => (await this.query<T>(collection, filters)).data,
      callback,
      [] as T[],
    );
  }

  private poll<R>(
    read: () => Promise<R>,
    callback: (data: R, error?: unknown) => void,
    empty: R,
  ): Unsubscribe {
    let active = true;
    const run = () =>
      void read()
        .then((v) => active && callback(v))
        .catch((e: unknown) => active && callback(empty, e));
    run();
    const timer = setInterval(run, this.options.pollMs ?? 15_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }

  serverTimestamp(): unknown {
    return undefined;
  }

  generateId(): string {
    return crypto.randomUUID();
  }
}
