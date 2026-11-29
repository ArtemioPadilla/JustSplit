import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// B21p: Prettier is enforced, not advisory. The umbrella `check` (what ci.yml,
// ship.sh and centinela run) must include `format:check`, so an unformatted
// file fails the gate instead of drifting back to ~490 files.
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
  scripts: Record<string, string>;
};

describe('format:check gate (B21p)', () => {
  it('defines format:check as prettier --check', () => {
    expect(pkg.scripts['format:check']).toBe('prettier --check .');
  });

  it('is part of the umbrella check, in the parallel group next to lint', () => {
    const [parallel] = pkg.scripts.check.split('--serial');
    expect(parallel.split(/\s+/)).toContain('format:check');
    expect(parallel.split(/\s+/)).toContain('lint');
  });

  it('is exercised by CI through npm run check', () => {
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
    expect(ci).toMatch(/run: npm run check\s*$/m);
  });
});
