# 0033 — Connect a CyberEco account before groups move to the hub

## Status

`Proposed`

Date: 2026-12-26

## Context

JustSplit's groups, expenses and settlements are to move to the CyberEco hub's group records (hub ADR-015, PRs 213–216; JustSplit registered with its catalog in hub PR 217). Hub groups belong to hub accounts, which live in the hub's Supabase project, not in JustSplit's. Before any data can be copied, every person who uses JustSplit needs a CyberEco account that can be matched to their JustSplit account.

JustSplit is a static site with its own Supabase project and no server of its own, so it cannot verify a hub token on a server and record "this JustSplit user is that CyberEco account" in a way the copy could trust.

## Decision

1. **Step 1 (this ADR):** a signed-in person can connect their CyberEco account from `/profile` (`CyberEcoConnect`). It uses `@cyber-eco/sdk` (vendored, `vendor/cyber-eco-sdk-0.1.0.tgz`): PKCE sign-in to the hub, back to `/auth/cybereco/`, kept apart from `/auth/callback/`, where supabase-js reads its own `?code`. JustSplit's own sign-in, session and data are untouched, and nothing about the CyberEco account is written to JustSplit's database.
2. Off unless the build sets `PUBLIC_CYBERECO_CONNECT=true`; `PUBLIC_CYBERECO_HUB_URL` (default `https://cybere.co`) names the hub, and the CSP's `connect-src` gains that origin only when it is on. The SDK loads with `import()`, outside every page's static JS budget.
3. **Later steps (not built):** copy each group into the hub under its members' CyberEco accounts, matched by **verified email** on the server side by a script run by the owner, never by anything the browser sent. The copy leaves JustSplit's database as it is, the way back until the checks pass. Then switch JustSplit's data layer and sign-in to the hub.

Still to decide (owner): expenses and settlements with no group (friend-to-friend), receipt files (the hub has no files yet), friendships, and how the invite-only beta maps to CyberEco.

## Consequences

**Positive** — people can create their CyberEco account at their own pace, with nothing to undo; the copy has a target account for everyone who connected.

**Negative** — for a while there are two sign-ins; someone whose CyberEco email differs from their JustSplit email will not be matched automatically.

**Neutral** — a new dependency (`@cyber-eco/sdk`, zero runtime dependencies) and one new page.

## Supersedes

None.

## References

- cybereco-hub ADR-015 (group records), PRs 213–217
- [0011](./0011-supabase-via-cybereco-data-layer.md), [0016](./0016-cloudflare-pages-at-split-cybere-co.md), [0032](./0032-invite-only-beta.md)
