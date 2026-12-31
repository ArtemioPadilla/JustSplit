import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * B21i behaviour contracts, pinned at the source level where jsdom has no
 * rendering to test (forced colors, token contrast, Astro markup):
 *  1. Focus stays visible in forced-colors (Windows High Contrast) mode.
 *  2. Form-control borders reach 3:1 against the page (WCAG 1.4.11).
 *  3. The theme toggle has ONE accessible state signal, not two.
 *  4. Every page has an h1; required expense fields are announced.
 *  5. Charts expose no unnamed focusable role=application inside role=img.
 */
const ROOT = resolve(__dirname, '..', '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(tsx|astro)$/.test(name) && !/\.test\./.test(name)) out.push(full);
  }
  return out;
}

describe('forced-colors focus (B21i)', () => {
  it('no shared component removes the outline without a transparent replacement', () => {
    const offenders = walk(resolve(ROOT, 'src')).filter((f) =>
      /focus-visible:outline-none/.test(readFileSync(f, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });

  it('global.css restores a visible focus outline under forced-colors', () => {
    const css = read('src/styles/global.css');
    expect(css).toMatch(
      /@media\s*\(forced-colors:\s*active\)[\s\S]*:focus-visible[\s\S]*outline:\s*2px solid/,
    );
  });
});

describe('form-control border contrast (B21i)', () => {
  it('--input is a darker token than the decorative --border in light mode', () => {
    const css = read('src/styles/global.css');
    const input = css.match(/--input:\s*light-dark\(oklch\(([\d.]+) 0 0\)/);
    expect(input).not.toBeNull();
    // oklch lightness <= 0.65 on white gives >= 3:1.
    expect(Number(input![1])).toBeLessThanOrEqual(0.65);
  });
});

describe('theme toggle (B21i)', () => {
  it('uses a fixed label with aria-pressed, never a changing action label', () => {
    const src = read('src/components/common/ThemeToggle.astro');
    expect(src).toContain('aria-pressed');
    expect(src).not.toMatch(/Switch to (light|dark) theme/);
    expect(src).not.toMatch(/setAttribute\(\s*'aria-label'/);
  });
});

describe('headings and required fields (B21i)', () => {
  it('the reset-password page renders an h1, not an h2, as its page heading', () => {
    const src = read('src/components/islands/ResetPasswordIsland.tsx');
    expect(src).toMatch(/<h1[^>]*>Reset your password/);
    expect(src).toMatch(/<h1[^>]*>Choose a new password/);
  });

  it('the expense form marks description and amount as required and lays Category out as a column', () => {
    const src = read('src/components/features/expenses/ExpenseForm.tsx');
    expect(src).toMatch(/id="expense-form-description"[^>]*aria-required/);
    expect(src).toMatch(/id="expense-form-amount"[^>]*aria-required/);
    expect(src).toMatch(
      /<FormItem className="flex flex-col">\s*<FormLabel htmlFor="expense-form-category"/,
    );
  });
});

describe('charts (B21i)', () => {
  it.each(['area-chart', 'bar-chart', 'line-chart', 'donut-chart', 'gauge', 'sparkline'])(
    '%s turns off the unnamed focusable accessibility layer',
    (name) => {
      const src = read(`src/components/ui/charts/${name}.tsx`);
      expect(src).toMatch(/accessibilityLayer=\{false\}/);
    },
  );
});
