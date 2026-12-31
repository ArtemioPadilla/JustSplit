import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * B21m (Inceptor #334): CI cost guardrails, as far as they fit JustSplit.
 * Text-level pins on ci.yml (same style as the other workflow tests).
 *
 * The invariant that matters: a docs-only PR must still PRODUCE the required
 * checks (Build & Check, RLS & contract). A job skipped by a job-level `if`
 * reports "skipped", which branch protection counts as passing only by
 * accident; here the jobs always run and only their heavy STEPS are skipped,
 * so the check name is green-by-running, never green-by-skipping.
 */
const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');
const ci = read('.github/workflows/ci.yml');

/** Split a workflow into its top-level jobs: name -> body. */
function jobs(text: string): Record<string, string> {
  const body = text.slice(text.indexOf('\njobs:\n') + 7);
  const out: Record<string, string> = {};
  let name = '';
  for (const line of body.split('\n')) {
    const m = /^ {2}([\w-]+):\s*$/.exec(line);
    if (m) {
      name = m[1] ?? '';
      out[name] = '';
    } else if (name) out[name] += line + '\n';
  }
  return out;
}

/** The steps of a job body, each as its text (without the leading "- "). */
const steps = (body: string) =>
  body
    .slice(body.indexOf('    steps:\n'))
    .split(/\n {6}- /)
    .slice(1);

describe('ci.yml: the changes gate', () => {
  const j = jobs(ci);

  it('has a changes job that runs scripts/ci-changes.mjs, only on pull_request (no billed minute on push)', () => {
    expect(j.changes).toContain('scripts/ci-changes.mjs');
    expect(j.changes).toMatch(/^ {4}if: github\.event_name == 'pull_request'$/m);
    expect(j.changes).toContain('fetch-depth: 0');
    expect(j.changes).toContain('BASE_REF: ${{ github.base_ref }}');
  });

  it.each([
    ['build', 'Build & Check'],
    ['rls', 'RLS & contract (supabase start)'],
  ])('%s keeps its required-check name %j and always runs (no job-level skip)', (key, name) => {
    const body = j[key] ?? '';
    expect(body).toContain(`name: ${name}`);
    expect(body).toMatch(/needs: changes/);
    // A job-level `if` on the gate would turn a docs-only PR into a skipped check.
    expect(body).toMatch(/^ {4}if: \$\{\{ !cancelled\(\) \}\}$/m);
    expect(body).not.toMatch(/^ {4}if:.*heavy/m);
  });

  it.each(['build', 'rls'])(
    'every step of %s after checkout is gated on the changes output, fail-safe',
    (key) => {
      const rest = steps(j[key] ?? '').filter((s) => !s.startsWith('uses: actions/checkout'));
      expect(rest.length).toBeGreaterThan(3);
      for (const s of rest) {
        expect(s, s.split('\n')[0]).toMatch(/needs\.changes\.outputs\.heavy != 'false'/);
      }
    },
  );

  it("gates with != 'false', never == 'true': an unknown or empty output runs everything", () => {
    expect(ci).not.toMatch(/outputs\.heavy == 'true'/);
    expect(ci).toContain("success() && needs.changes.outputs.heavy != 'false'");
  });

  it('the stack is still stopped on failure, but only when it was started', () => {
    expect(j.rls).toMatch(/always\(\) && needs\.changes\.outputs\.heavy != 'false'/);
  });

  it('deploy still needs build and rls, so a skipped heavy run can only ever follow a docs-only PR (no deploy on PRs)', () => {
    expect(j.deploy).toMatch(/needs: \[build, rls\]/);
    expect(j.deploy).toContain("github.event_name == 'push'");
  });

  it('actions stay SHA-pinned (no new unpinned refs)', () => {
    for (const m of ci.matchAll(/^\s*-?\s*uses:\s+(\S+)@(\S+)/gm)) {
      if (!/^(actions|github)\//.test(m[1] ?? '') && !(m[1] ?? '').startsWith('./')) {
        expect(m[2]).toMatch(/^[0-9a-f]{40}$/);
      }
    }
  });
});

describe('docs and agent wiring', () => {
  it('AGENTS.md has a CI budget section with the rules', () => {
    const a = read('AGENTS.md');
    expect(a).toMatch(/^## CI budget/m);
    for (const needle of ['draft', 'validate locally', 'update branch', '10', 'stop usage']) {
      expect(a.toLowerCase()).toContain(needle.toLowerCase());
    }
  });

  it('CLAUDE.md and the three agents point to AGENTS.md', () => {
    for (const f of [
      'CLAUDE.md',
      '.claude/agents/prometeo.md',
      '.claude/agents/forja.md',
      '.claude/agents/centinela.md',
    ]) {
      expect(read(f), f).toContain('AGENTS.md');
    }
  });

  it('the runbook documents the gate, the required checks and the budget', () => {
    const r = read('docs/runbooks/ci-cost.md');
    for (const needle of [
      'Changes gate',
      'docs-only',
      'Build & Check',
      'RLS & contract',
      'green-by-running',
      'stop usage',
      'scripts/ci-changes.mjs',
      'DOCS_ONLY',
    ]) {
      expect(r, needle).toContain(needle);
    }
  });
});
