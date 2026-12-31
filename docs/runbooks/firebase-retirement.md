# Runbook — delete the Firebase project (plan B20)

|              |                                                                                                                                                                                                                                                                       |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Decision     | [ADR 0009](../decisions/0009-cutover-and-firebase-retirement.md) decision 4: delete project `justsplit-eef51` with **no Firestore export, no rollback window and no "we moved" page**. Nobody ever used the `*.web.app` app and there is no data anyone keeps (owner) |
| When         | Any time before the cutover merge (runbook [`cutover.md`](./cutover.md) step P7). Nothing in the Astro tree depends on Firebase                                                                                                                                       |
| Who          | Owner (needs the Owner role on the Google Cloud project, and GitHub admin for step F6). The agent only does the repository cleanup, in the cutover-cleanup PR                                                                                                         |
| Time         | About 20 minutes                                                                                                                                                                                                                                                      |
| Irreversible | Yes. Google Cloud keeps a deleted project restorable for about 30 days and then purges it; that is the platform's behaviour, not a plan. The project ID `justsplit-eef51` can never be reused                                                                         |

This used to be a staged retirement with a log (spec D5's 14-day window). It is now one deletion with a short
inventory before and a check list after; record the inventory output and the final checks in the B20 issue.

## What goes away

Deleting the project deletes everything in it at once:

| Resource                                                                                                                                         | Where it came from                                                                      | After deletion                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Firebase Hosting sites `justsplit-eef51.web.app`, `justsplit-eef51.firebaseapp.com`                                                              | the Next app (`firebase.json` `hosting` with `frameworksBackend`, region `us-central1`) | answer "Site Not Found"                                                                                                                                                    |
| The Next SSR backend (Cloud Functions / Cloud Run service created by the frameworks integration) and any App Hosting backend (`apphosting.yaml`) | `firebase deploy`, App Hosting                                                          | deleted; nothing can build `main` after the merge                                                                                                                          |
| Firebase Auth users                                                                                                                              | the Next app's sign-in                                                                  | deleted (none are kept; the Astro app uses Supabase Auth)                                                                                                                  |
| Firestore database, its rules and indexes                                                                                                        | `src/firebase/firestore.rules`, `firestore.indexes.json` on the Next tree               | deleted, no export                                                                                                                                                         |
| Cloud Storage buckets (`justsplit-eef51.appspot.com` / `.firebasestorage.app`), Artifact Registry images                                         | deploys                                                                                 | deleted                                                                                                                                                                    |
| Service accounts and their keys, API keys (the public web config in the Next tree's `src/firebase/config.ts`)                                    | project setup, `FIREBASE_SERVICE_ACCOUNT*`                                              | revoked; the key in git history becomes inert                                                                                                                              |
| OAuth clients and the consent screen of this project                                                                                             | Firebase Auth's Google provider                                                         | deleted. **The future Google sign-in client for Supabase must not be created in this project** (SETUP "Enable Google later": create it in a separate Google Cloud project) |

## Steps

### F1 [O] Inventory (read-only, 5 minutes)

```sh
firebase login                                    # or: gcloud auth login
firebase projects:list | grep justsplit-eef51
firebase hosting:sites:list          --project justsplit-eef51
firebase apphosting:backends:list    --project justsplit-eef51
gcloud functions list                --project justsplit-eef51
gcloud run services list             --project justsplit-eef51
gcloud storage buckets list          --project justsplit-eef51 --format='value(name)'
gcloud billing projects describe justsplit-eef51
```

Also in the console: Hosting → each site → **Custom domains**. If a domain on `cybere.co` (or any other) was
ever connected, note it for F7. Paste the output into the B20 issue.

### F2 [O] Confirm the premise (2 minutes)

The decision rests on "never used by real people". Look once, without exporting anything:

- Authentication → Users: the count, and whether any address is not the owner's or a test account;
- Firestore → Data: whether any collection holds documents.

**If a real person's account or data shows up, stop** and decide again with that fact: the ADR's
Stakeholder Analysis assumes there is none. Otherwise continue; nothing is exported.

### F3 [O] Disconnect GitHub from Google (3 minutes)

App Hosting and Cloud Build connect to GitHub through a GitHub App, which outlives the project unless it is
removed:

- GitHub → Settings (the owner's account) → Applications → Installed GitHub Apps: **Firebase App Hosting**
  and/or **Google Cloud Build**, if present → Configure → remove `JustSplit` from its repository access (or
  uninstall it if nothing else uses it);
- Repository → Settings → Webhooks: delete any hook pointing at `*.googleapis.com` / `*.cloud.google.com`.

### F4 [O] Delete the project (3 minutes)

Firebase console → `justsplit-eef51` → Project settings (gear) → General → **Delete project**, tick the
acknowledgements, type the project ID. Or:

```sh
gcloud projects delete justsplit-eef51
```

### F5 [O] Billing (2 minutes)

Google Cloud console → Billing → the billing account → **My projects**: `justsplit-eef51` is gone or shows as
pending deletion with billing disabled. Delete any budget or alert that only watched this project.

### F6 [O] GitHub secrets (2 minutes)

```sh
gh secret list --repo ArtemioPadilla/JustSplit | grep -i firebase
gh secret delete FIREBASE_SERVICE_ACCOUNT_JUSTSPLIT_EEF51 --repo ArtemioPadilla/JustSplit   # each name the list printed
```

(Or Settings → Secrets and variables → Actions.) Nothing reads them since #2 deleted the Firebase workflows.
The preflight warns (`github.secret.FIREBASE_SERVICE_ACCOUNT*`) while any is left.

### F7 [O] DNS leftovers (2 minutes)

In the Cloudflare zone `cybere.co` (and any other zone noted in F1), delete records that only served Firebase
Hosting: `A`/`AAAA` records pointing at Firebase's hosting addresses (`199.36.158.100` and similar), and the
`TXT` verification records Firebase asked for when a custom domain was connected. On 2026-11-29 neither
`justsplit.cybere.co` nor `split.cybere.co` existed in DNS, so there may be nothing to remove. **Do not touch**
the `justsplit` `AAAA 100::` placeholder or the Redirect Rule (ADR 0016), or anything the Pages project created.

### F8 [A] Repository cleanup (in the cutover-cleanup PR)

Done by the agent in [`cutover.md`](./cutover.md) step P6, not here: delete `firebase.json`, `.firebaserc`,
`firestore.indexes.json`, `apphosting.yaml`, `apphosting.emulator.yaml` and
`docs/development/firebase-deployment.md` from `inceptor`. The Next tree's `src/firebase/` and Firebase
dependencies are already gone from `inceptor` (B1) and stay reachable under the `next-final` tag.

## Final checks

| Check                                                                       | Expected                                                                                                            |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `gcloud projects describe justsplit-eef51 --format='value(lifecycleState)'` | `DELETE_REQUESTED` (then not found after the purge)                                                                 |
| `curl -sI https://justsplit-eef51.web.app/ \| head -1`                      | `404` ("Site Not Found")                                                                                            |
| `gh secret list --repo ArtemioPadilla/JustSplit \| grep -ci firebase`       | `0`                                                                                                                 |
| Installed GitHub Apps / repository webhooks                                 | no Firebase App Hosting / Cloud Build access to `JustSplit`                                                         |
| `node scripts/cutover/preflight.mjs`                                        | no `github.secret.FIREBASE_SERVICE_ACCOUNT*` row                                                                    |
| SETUP.md §4                                                                 | the B20a step 8 and B20 "Delete the Firebase project" rows ticked and dated (in the cleanup PR or the C8 follow-up) |

## If someone asks to undo it

Within about 30 days the project can technically be restored (`gcloud projects undelete justsplit-eef51`).
Do not, without a new owner decision recorded as an ADR amendment: the Next SSR backend has not been redeployed
since #2, so a restored project would serve whatever was last deployed with nobody maintaining it, and the
decision was made precisely to remove that surface.
