# Design sketches (Track F, 2026-12)

Self-contained HTML sketches for the top three features in
`docs/planning/2026-12-feature-roadmap.md`. Each file has two or three visual directions, with a
recommendation and the trade-offs of each.

| Feature | Sketch | Spec |
|---|---|---|
| F1 Share a settle-up summary and reminders | [`f1-share-summary/index.html`](f1-share-summary/index.html) | `docs/superpowers/specs/2026-11-29-f1-share-summary-and-reminders-design.md` |
| F2 Invite to a group by link | [`f2-invite-by-link/index.html`](f2-invite-by-link/index.html) | `docs/superpowers/specs/2026-11-29-f2-invite-by-link-design.md` |
| F3 Recurring expenses: due to add | [`f3-recurring/index.html`](f3-recurring/index.html) | `docs/superpowers/specs/2026-11-29-f3-recurring-expenses-design.md` |

- **Open locally**: just open the file in a browser; no build step, no network requests.
- **Tokens**: the `:root` block is copied verbatim from `src/styles/global.css` (the `light-dark()`
  pairs, without the unused `--sidebar-*`). No new colours are introduced. If the app's tokens change,
  re-copy that block. Fonts fall back to the system stack when Hanken Grotesk and Fraunces are not
  installed, because the app loads them from Google Fonts and these files load nothing.
- **Themes**: a Light / Dark / System toggle in the header, using the app's own mechanism (a `.light` or
  `.dark` class on `<html>` driving `color-scheme`). `?theme=dark` or `?theme=light` in the URL forces one,
  for screenshots.
- **Widths**: checked at 375px and 1280px in both themes with Playwright (Chromium) on 2026-11-29: no
  horizontal overflow, no console errors. Dialogs become bottom sheets under 640px.
- **These are sketches, not components.** They are not imported by the app, not part of `npm run
  check`, and not under `src/`. The QR code in F2 is a decorative placeholder, not a scannable code.
  The production versions are built from `src/components/ui/*` in the issues each spec lists.
