import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { helpCategories } from '@/lib/help-content';

/**
 * F10b (spec F10 §3, §8): the `/invites` shell, the sign-up island, the places that link to them and the
 * build gates that list pages. Source-text checks in the style of `insights-page.test.ts`.
 */
const ROOT = resolve(__dirname, '..', '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const src = read('src/pages/invites.astro');

describe('/invites shell', () => {
  it('mounts InvitesIsland client-only, once, with app navigation', () => {
    expect(src).toMatch(/<InvitesIsland\s+client:only="react"/);
    expect(src.match(/client:/g)).toHaveLength(1);
    expect(src).toMatch(/<BaseLayout[^>]*\bappNav\b/);
  });

  it('has a static skeleton fallback and a no-JS message', () => {
    expect(src).toMatch(/slot="fallback"/);
    expect(src).toMatch(/<noscript>/);
  });

  it('wraps the island in a <main> landmark and links the base-aware landing page', () => {
    expect(src).toMatch(/<main[^>]*>[\s\S]*<InvitesIsland/);
    expect(src).toMatch(/withBase\('\/landing\/'\)/);
  });

  it('is noindex (a signed-in page)', () => {
    expect(src).toMatch(/noindex/);
  });
});

describe('the island composition', () => {
  const island = read('src/components/islands/InvitesIsland.tsx');
  it('is ErrorBoundary > AuthIsland > AuthGate with the h1 outside the gate', () => {
    expect(island).toMatch(
      /<h1[\s\S]*Invite friends &amp; family|<h1[\s\S]*Invite friends & family/,
    );
    expect(island.indexOf('<h1')).toBeLessThan(island.indexOf('<AuthGate'));
    expect(island).toMatch(/<ErrorBoundary[\s\S]*<AuthIsland>[\s\S]*<AuthGate>/);
  });
});

describe('/auth/signup/ mounts the invitation island', () => {
  const page = read('src/pages/auth/signup.astro');
  it('uses SignUpIsland, still one client island', () => {
    expect(page).toMatch(/<SignUpIsland[\s\S]*client:only="react"/);
    expect(page.match(/client:/g)).toHaveLength(1);
  });
  it('no longer says "Sign up" as the page title (it is the invitation page)', () => {
    expect(page).toMatch(/title=\{`Join/);
  });
});

describe('/invites is covered by the build gates', () => {
  it('axe smoke run lists /invites and the invite-only sign-up state', () => {
    const axe = read('scripts/axe-smoke.mjs');
    expect(axe).toMatch(/'\/invites'/);
    expect(axe).toMatch(/'\/auth\/signup\/'/);
  });
  it('check:dist checks the signed-in navigation for /invites', () => {
    const dist = read('scripts/check-dist.mjs');
    expect(dist).toMatch(/dist\/invites\/index\.html/);
  });
  it('has its own budget in the app group, below the group ceiling', () => {
    const budgets = JSON.parse(read('performance-budgets.json')) as {
      groups: {
        app: { maxStaticJsGzKb: number; pages: string[]; overrides: Record<string, number> };
        auth: { maxStaticJsGzKb: number };
      };
    };
    const kb = budgets.groups.app.overrides['/invites'];
    expect(kb).toBeGreaterThan(0);
    expect(kb).toBeLessThanOrEqual(budgets.groups.app.maxStaticJsGzKb);
    expect(budgets.groups.app.pages).toContain('/invites');
    // Existing budgets are never raised to absorb a change (check-budgets policy).
    expect(budgets.groups.auth.maxStaticJsGzKb).toBeLessThanOrEqual(220);
  });
  it('the live smoke walks the real invitation flow, with no allowlist hack left', () => {
    const live = read('scripts/live-smoke.mjs');
    expect(live).not.toMatch(/TODO\(F10b\)/);
    expect(live).toMatch(/invite_required/);
    expect(live).toMatch(/\/invites/);
  });
});

describe('where people find /invites', () => {
  it('the account menu links to it', () => {
    expect(read('src/components/islands/UserAccountMenu.tsx')).toMatch(
      /withBase\('\/invites\/?'\)/,
    );
  });
  it('the Friends page links to it', () => {
    const friends = read('src/components/islands/FriendsIsland.tsx');
    const add = read('src/components/features/friends/AddFriendForm.tsx');
    expect(friends + add).toMatch(/withBase\('\/invites\/?'\)/);
  });
  it('is not a primary nav item (spec: user menu and Friends)', () => {
    expect(read('src/lib/app-nav.ts')).not.toMatch(/invites/);
  });
});

describe('honest copy about the gate', () => {
  it('the landing and about CTAs say "Join with an invitation"', () => {
    for (const page of ['src/pages/landing.astro', 'src/pages/about.astro']) {
      const text = read(page);
      expect(text, page).toMatch(/Join with an invitation/);
      expect(text, page).not.toMatch(/Get started/);
    }
  });
  it('the sign-in form links to joining with an invitation, not "Sign up"', () => {
    expect(read('src/components/islands/LoginForm.tsx')).toMatch(/Join with an invitation/);
  });
  it('the help FAQ covers why invite-only, how to invite, what happens on join and removing a friend', () => {
    const faqs = helpCategories().flatMap((c) => c.faqs);
    const text = faqs.map((f) => `${f.question}\n${f.answer}`).join('\n');
    expect(faqs.some((f) => /invite-only|invitation only|why.*invit/i.test(f.question))).toBe(true);
    expect(faqs.some((f) => /how do i invite/i.test(f.question))).toBe(true);
    expect(faqs.some((f) => /what happens when .*(join|invit)/i.test(f.question))).toBe(true);
    expect(faqs.some((f) => /remove a friend/i.test(f.question))).toBe(true);
    expect(text).not.toMatch(/waitlist|waiting list/i);
    // The old "register with your email address" answer implied open sign-up.
    expect(text).not.toMatch(/register with your email address/i);
  });
});

describe('the dashboard and the group form', () => {
  it('the dashboard shows the first-join card on both its states', () => {
    const dash = read('src/components/islands/DashboardIsland.tsx');
    expect(dash).toMatch(/useFirstJoin/);
    expect(dash).toMatch(/<FirstJoinCard/);
    expect(dash.match(/\{firstJoinCard\}/g)?.length).toBeGreaterThanOrEqual(2);
  });
  it('the group form preselects the inviter from ?with=', () => {
    expect(read('src/components/features/groups/GroupForm.tsx')).toMatch(/['"]with['"]/);
  });
  it('the OAuth/confirmation callback claims the invitation after the session exists', () => {
    expect(read('src/components/islands/AuthCallbackIsland.tsx')).toMatch(/claimInviteAfterSignIn/);
  });
});

describe('/showcase', () => {
  const show = read('src/pages/showcase.astro');
  it('shows InviteCard, InviteCodeInput and InviteRow', () => {
    expect(show).toMatch(/ShowcaseInvites/);
    const island = read('src/components/islands/ShowcaseInvitesImpl.tsx');
    for (const name of ['InviteCard', 'InviteCodeInput', 'InviteRow']) {
      expect(island, name).toMatch(new RegExp(`<${name}\\b`));
    }
  });
  it('shows the group admin pieces (F2c) in a chunk loaded by the lazy one, never in the page itself', () => {
    expect(read('src/components/islands/ShowcaseInvitesImpl.tsx')).toMatch(
      /import\(['"]\.\/ShowcaseGroupInvites['"]\)/,
    );
    const group = read('src/components/islands/ShowcaseGroupInvites.tsx');
    for (const name of ['InviteLinkDialog', 'GroupLinksList']) {
      expect(group, name).toMatch(new RegExp(`<${name}\\b`));
      expect(show, name).not.toMatch(new RegExp(name));
    }
  });
});
