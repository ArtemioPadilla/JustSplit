// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildErrorReportBody, redactUrl } from '@/lib/report-issue';

/**
 * B21m (Inceptor #321): issue reports (FeedbackFAB, ErrorBoundary, HydrationCanary) are
 * filed as PUBLIC GitHub issues. JustSplit's URLs carry `?event=`, `?group=` and auth
 * codes, and query strings and fragments also carry magic-link / OAuth tokens
 * (`#access_token=...`), password-reset codes and ids, so reports must keep origin + path only.
 */
describe('redactUrl', () => {
  it('drops query and fragment values from absolute URLs', () => {
    expect(
      redactUrl('https://split.example/auth/callback?code=abc&next=/x#access_token=SECRET'),
    ).toBe('https://split.example/auth/callback?[redacted]#[redacted]');
  });

  it('leaves clean URLs untouched', () => {
    expect(redactUrl('https://split.example/docs/')).toBe('https://split.example/docs/');
  });

  it('handles relative request URLs captured by the network log', () => {
    expect(redactUrl('/api/search?q=my+private+query')).toBe('/api/search?[redacted]');
  });

  it('never throws and never echoes an unparseable input with a query', () => {
    expect(redactUrl('::not a url?token=1')).toBe('::not a url?[redacted]');
    expect(redactUrl('')).toBe('');
  });
});

describe('buildErrorReportBody', () => {
  afterEach(() => window.history.replaceState({}, '', '/'));

  it('reports the current URL without its query or fragment', () => {
    window.history.replaceState(
      {},
      '',
      '/settlements/?event=EVT-SECRET&token=SECRET#access_token=SECRET2',
    );
    const body = buildErrorReportBody({ error: new Error('boom') });
    expect(body).not.toContain('SECRET');
    expect(body).toContain('/settlements/?[redacted]#[redacted]');
  });
});

describe('FeedbackFAB diagnostics', () => {
  const fab = readFileSync(join(process.cwd(), 'src/components/common/FeedbackFAB.astro'), 'utf8');

  it('never puts the raw location.href into the diagnostics', () => {
    expect(fab).not.toMatch(/url:\s*location\.href/);
    expect(fab).toMatch(/url:\s*redact\(location\.href\)/);
  });

  it('redacts captured network request URLs', () => {
    expect(fab).toMatch(/url:\s*redact\(urlStr\)/);
  });
});
