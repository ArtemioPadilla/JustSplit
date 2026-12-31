import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { helpCategories } from '@/lib/help-content';

/**
 * F1b (spec 2026-11-29 §3.4, §3.5, §9 item 6): the pieces that are copy and CSS rather than
 * behaviour. The help page must say the reminder note is per device and that JustSplit sends
 * nothing; the print stylesheet must show only the summary.
 */
const ROOT = resolve(__dirname, '..', '..');
const read = (file: string) => readFileSync(resolve(ROOT, file), 'utf8');

describe('help: "Sharing a summary"', () => {
  const section = helpCategories().find((c) => c.name === 'Sharing a summary');
  const text = (section?.faqs ?? []).map((f) => `${f.question} ${f.answer}`).join('\n');

  it('exists and is anchored for the help sidebar', () => {
    expect(section?.id).toBe('sharing');
  });

  it('says the reminder note is per device', () => {
    expect(text).toMatch(/only on this device/);
    expect(text).toMatch(/not synced/);
  });

  it('says nothing is sent by JustSplit', () => {
    expect(text).toMatch(/Nothing is sent by /);
  });

  it('names only controls that exist in the app', () => {
    const dialog = read('src/components/features/settlements/ShareSummaryDialogImpl.tsx');
    const pending = read('src/components/features/settlements/PendingPanel.tsx');
    const island = read('src/components/islands/SettlementsIsland.tsx');
    expect(island).toContain('Share summary');
    expect(pending).toContain('Share what I owe');
    expect(pending).toContain('Remind');
    expect(dialog).toContain('Print / Save as PDF');
    for (const label of ['Share summary', 'Remind', 'Share what I owe', 'Print / Save as PDF']) {
      expect(text).toContain(label);
    }
  });
});

describe('print stylesheet', () => {
  const css = read('src/styles/global.css');

  it('shows only the summary in print, never on screen', () => {
    expect(css).toMatch(/\[data-print-summary\]\s*\{\s*display:\s*none/);
    expect(css).toMatch(/@media print\s*\{[\s\S]*html\[data-printing-summary\]/);
    expect(css).toMatch(/body > :not\(:has\(\[data-print-summary\]\)\)\s*\{\s*display:\s*none/);
  });

  it("zeroes the dialog's Tailwind centring offset in print (#88)", () => {
    // Tailwind v4's `-translate-x-1/2 -translate-y-1/2` set the CSS `translate` property from
    // `--tw-translate-x/y`; `transform: none` does not reset it, so the summary printed half off
    // the page. `translate: none` would not survive the build's minifier (check:dist pins the
    // built CSS), so the rule zeroes the variables.
    const block = css.match(/\[role='dialog'\]:has\(\[data-print-summary\]\)\s*\{([^}]*)\}/)?.[1];
    expect(block).toBeDefined();
    expect(block).toMatch(/--tw-translate-x:\s*0\s*!important/);
    expect(block).toMatch(/--tw-translate-y:\s*0\s*!important/);
  });

  it('prints on the light theme', () => {
    expect(css).toMatch(/html\[data-printing-summary\]\s*\{\s*color-scheme:\s*light/);
  });
});
