import type {
  Group,
  GroupHandle,
  GroupMember,
  GroupMembership,
  GroupRecord,
  GroupRefInput,
  GroupsClient,
} from '@cyber-eco/sdk/groups';

/**
 * In-memory stand-in for `@cyber-eco/sdk/groups` (tests only): one shared
 * "hub" with several accounts, enough of the Groups API's rules to test the
 * adapter against (members only, record ids and versions made by the hub,
 * If-Match, idempotency keys, refs sorted by role then member id).
 */
interface FakeGroup extends Group {
  members: Array<GroupMember & { account: string }>;
  records: Array<GroupRecord<Record<string, unknown>>>;
  keys: Map<string, string>;
  ended: boolean;
}

export class FakeHub {
  groups = new Map<string, FakeGroup>();
  private seq = 0;
  id(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }
  now(): string {
    return new Date(Date.UTC(2026, 11, 26, 0, 0, this.seq)).toISOString();
  }
  client(account: string): GroupsClient {
    return fakeClient(this, account);
  }
}

class Conflict extends Error {}

function fakeClient(hub: FakeHub, account: string): GroupsClient {
  const me = (g: FakeGroup) => g.members.find((m) => m.account === account && m.state === 'active');
  const mustBeMember = (id: string) => {
    const g = hub.groups.get(id);
    const m = g && !g.ended ? me(g) : undefined;
    if (!g || !m) throw new Error('not_found');
    return { g, m };
  };
  const info = (g: FakeGroup): Group => ({
    id: g.id,
    name: g.name,
    currency: g.currency,
    timeZone: g.timeZone,
    settings: g.settings,
    version: g.version,
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
  });
  const refsOut = (g: FakeGroup, refs: GroupRefInput[] = []) =>
    [...refs]
      .sort((a, b) =>
        a.role === b.role ? a.memberId.localeCompare(b.memberId) : a.role.localeCompare(b.role),
      )
      .map((r) => {
        const m = g.members.find((x) => x.memberId === r.memberId);
        if (!m) throw new Error('validation_failed: ref names a non-member');
        return {
          role: r.role,
          member: { memberId: m.memberId, label: m.label },
          amount: r.amount ?? null,
        };
      });

  const handle = (id: string): GroupHandle => ({
    id,
    async get() {
      try {
        return info(mustBeMember(id).g);
      } catch {
        return null;
      }
    },
    async update(patch, { ifMatch }) {
      const { g } = mustBeMember(id);
      if (g.version !== ifMatch) throw new Conflict('conflict');
      Object.assign(g, patch, { version: g.version + 1, updatedAt: hub.now() });
      return info(g);
    },
    async leave() {
      const { g, m } = mustBeMember(id);
      m.state = 'left';
      m.leftAt = hub.now();
      g.ended = !g.members.some((x) => x.state === 'active');
      return { groupEnded: g.ended };
    },
    async members() {
      return mustBeMember(id).g.members.map(({ account: _a, ...m }) => ({ ...m }));
    },
    async invite() {
      mustBeMember(id);
      return { inviteId: hub.id('inv'), token: `token:${id}`, expiresAt: hub.now() };
    },
    async openRole(memberId, role, window) {
      const { g } = mustBeMember(id);
      const t = g.members.find((x) => x.memberId === memberId && x.state === 'active');
      if (!t) throw new Error('not_found');
      t.roles = [...new Set([...t.roles, role])];
      return {
        id: hub.id('role'),
        memberId,
        role,
        startsOn: window.startsOn,
        endsOn: window.endsOn ?? null,
      };
    },
    async closeRole() {
      throw new Error('not used');
    },
    async records<T>(type: string) {
      const { g } = mustBeMember(id);
      return {
        data: g.records.filter((r) => r.type === type) as unknown as GroupRecord<T>[],
        next: null,
      };
    },
    async createRecord<T>(
      type: string,
      data: T,
      options: {
        idempotencyKey?: string;
        level?: 'personal' | 'group';
        refs?: GroupRefInput[];
      } = {},
    ) {
      const { g, m } = mustBeMember(id);
      const key = options.idempotencyKey ?? hub.id('key');
      const prior = g.keys.get(`${account}:${key}`);
      if (prior) return g.records.find((r) => r.id === prior) as unknown as GroupRecord<T>;
      const at = hub.now();
      const r: GroupRecord<Record<string, unknown>> = {
        id: hub.id('rec'),
        type,
        level: options.level ?? 'group',
        data: structuredClone(data) as Record<string, unknown>,
        refs: refsOut(g, options.refs),
        version: 1,
        contentSha256: 'x',
        author: { memberId: m.memberId, label: m.label },
        createdAt: at,
        updatedAt: at,
      };
      g.records.push(r);
      g.keys.set(`${account}:${key}`, r.id);
      return r as unknown as GroupRecord<T>;
    },
    async record<T>(recordId: string) {
      const { g } = mustBeMember(id);
      return (g.records.find((r) => r.id === recordId) as unknown as GroupRecord<T>) ?? null;
    },
    async writeRecord<T>(
      recordId: string,
      data: T,
      options: { ifMatch: number; refs?: GroupRefInput[] },
    ) {
      const { g, m } = mustBeMember(id);
      const r = g.records.find((x) => x.id === recordId);
      if (!r) throw new Error('not_found');
      if (r.author.memberId !== m.memberId && !m.roles.includes('admin'))
        throw new Error('forbidden');
      if (r.version !== options.ifMatch) throw new Conflict('conflict');
      r.data = structuredClone(data) as Record<string, unknown>;
      if (options.refs) r.refs = refsOut(g, options.refs);
      r.version += 1;
      r.updatedAt = hub.now();
      return r as unknown as GroupRecord<T>;
    },
    async history() {
      return [];
    },
    async items() {
      return [];
    },
    async addItem() {
      throw new Error('not used');
    },
    async confirm() {
      throw new Error('not used');
    },
    async confirmations() {
      throw new Error('not used');
    },
    async events() {
      return { data: [], cursor: 0, hasMore: false };
    },
  });

  return {
    async list(): Promise<GroupMembership[]> {
      return [...hub.groups.values()]
        .filter((g) => !g.ended && me(g))
        .map((g) => ({ ...info(g), memberId: me(g)!.memberId }));
    },
    async create(group) {
      const at = hub.now();
      const g: FakeGroup = {
        id: hub.id('grp'),
        name: group.name,
        currency: group.currency,
        timeZone: group.timeZone,
        settings: group.settings ?? {},
        version: 1,
        createdAt: at,
        updatedAt: at,
        members: [],
        records: [],
        keys: new Map(),
        ended: false,
      };
      const memberId = hub.id('mem');
      g.members.push({
        account,
        memberId,
        label: group.label,
        state: 'active',
        joinedAt: at,
        leftAt: null,
        roles: [],
      });
      hub.groups.set(g.id, g);
      return { group: info(g), memberId };
    },
    async join({ token, label }) {
      const g = hub.groups.get(token.replace(/^token:/, ''));
      if (!g || g.ended) throw Object.assign(new Error('not_found'), { code: 'not_found' });
      const existing = me(g);
      if (existing) return { groupId: g.id, memberId: existing.memberId };
      const memberId = hub.id('mem');
      g.members.push({
        account,
        memberId,
        label,
        state: 'active',
        joinedAt: hub.now(),
        leftAt: null,
        roles: [],
      });
      return { groupId: g.id, memberId };
    },
    group: handle,
  };
}
