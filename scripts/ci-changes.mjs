#!/usr/bin/env node
/**
 * `changes` gate for the heavy CI steps (B21m, ported from Inceptor #334).
 *
 * Prints `heavy=true|false` to $GITHUB_OUTPUT. The workflow gates every step of
 * the two required jobs (Build & Check, RLS & contract) on it, but never the
 * jobs themselves: a required check must be green-by-running, not
 * green-by-skipping. FAIL-SAFE: it only says `false` when it can prove the heavy
 * steps are unnecessary (a pull-request diff made solely of files nothing reads).
 * Anything unknown, empty or erroring is `true`, and the workflow additionally
 * treats a failed/absent output as "run" (`!= 'false'`), so a bug here can only
 * cost minutes, never skip checks.
 *
 * DOCS_ONLY is a deliberately short allowlist of files NOTHING reads: not the
 * tests, not the check scripts, not the build. CLAUDE.md, README.md, LICENSE,
 * AGENTS.md, SETUP.md, docs/decisions/ and docs/runbooks/ are read by tests or scripts, so editing
 * them runs the full CI. src/tests/ci-changes.test.ts fails if an entry becomes
 * read.
 */
import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const DOCS_ONLY = [
  /^docs\/(api|architecture|design|development|planning|requirements|superpowers)\//,
  /^docs\/[^/]+\.(md|markdown)$/,
  /^(ROADMAP|CHANGELOG|CODE_OF_CONDUCT)\.md$/,
];

export function classify({ eventName, files }) {
  if (eventName !== 'pull_request') return { heavy: true, reason: `${eventName}: always full CI` };
  if (!Array.isArray(files) || files.length === 0)
    return { heavy: true, reason: 'no file list: fail-safe' };
  if (files.every((f) => DOCS_ONLY.some((re) => re.test(f)))) {
    return { heavy: false, reason: 'docs-only diff' };
  }
  return { heavy: true, reason: 'code or test-read files changed' };
}

function main() {
  const { GITHUB_EVENT_NAME: eventName, GITHUB_OUTPUT, BASE_REF } = process.env;
  let files;
  try {
    if (eventName === 'pull_request') {
      // --no-renames: otherwise a moved file lists only its destination, so moving
      // a file tests read into an allowlisted folder would look docs-only.
      files = execFileSync(
        'git',
        ['diff', '--no-renames', '--name-only', `origin/${BASE_REF}...HEAD`],
        { encoding: 'utf8' },
      )
        .split('\n')
        .filter(Boolean);
    }
  } catch (err) {
    console.log(
      `::warning::changes gate could not diff (${err instanceof Error ? err.message : err}); running full CI`,
    );
  }
  const { heavy, reason } = classify({ eventName, files });
  console.log(`heavy=${heavy} (${reason})`);
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `heavy=${heavy}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
