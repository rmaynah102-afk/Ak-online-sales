# AK Sale Cloudflare Gateway

This branch deploys a restricted Cloudflare Worker gateway in front of the existing
Firebase callable Functions. Firebase remains the authoritative backend.

## What the Worker does

- `GET /health` reports gateway status and the allowlisted callable count.
- `POST /call/{functionName}` forwards only the 31 callable function names exported
  by `functions/index.js` to the Firebase Functions endpoint in
  `us-central1` for project `ak-onlin-sales`.
- Requires a Bearer Firebase ID token before forwarding.
- Forwards Firebase App Check headers when supplied.
- Rejects unknown function names and non-JSON requests.
- Does not contain service-account credentials, Firebase Admin keys, or API tokens.

## Important security and production notes

This gateway does NOT migrate Firebase Admin SDK code to Cloudflare. Authentication
verification, owner-only checks, subscription expiry, tenant isolation, staff
permissions, Firestore transactions, backup/restore and all business logic remain
inside the existing Firebase Functions. Do not disable Firebase Functions.

The AK Sale 2.1.317 APK uses this Worker for the Merchant Code staff routes
(`/staff/provision`, `/staff/list`, and `/staff/revoke`). The Firebase callable
proxy route (`/call/{functionName}`) is not yet wired into the APK; the app still
calls Firebase callable Functions directly for owner provisioning, Google staff,
ads, cloud backup, and workspace operations. The Worker is therefore not a
replacement for Firebase Functions. A successful Worker deployment does not
prove that all callable functions are deployed or operational.

## GitHub Actions secrets

Add repository Actions secrets:

- `CLOUDFLARE_API_TOKEN`: a Cloudflare API token permitted to deploy Workers.
- `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account ID.

Never commit or send tokens, service-account JSON, private keys, or passwords in chat.

## Deployment

Push a change under `cloudflare/` to branch
`ak-pos-2.1.317-professional-base` to trigger
`.github/workflows/deploy-ak-sale-cloudflare.yml`, or run that workflow manually.
It uses the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets.

## Gateway route example

The client sends the same Firebase callable JSON body and Firebase ID token to:

`https://ak-sale-backend.painglin102.workers.dev/call/loadShopWorkspace`

The deployed Worker URL is `https://ak-sale-backend.painglin102.workers.dev`.
Do not redirect callable-function traffic through `/call` until each required
callable has passed authenticated integration tests.

## Public online invoices
- `POST /invoice/create` accepts a verified Firebase ID token and Firebase public API key, checks active shop membership/license and reads the sale from the caller's own tenant.
- The Worker creates a random 192-bit token and stores only its SHA-256 hash in the top-level `publicInvoices` collection using the caller's Firebase ID token.
- `GET /invoice?token=...` hashes the token and performs an unauthenticated single-document Firestore read; Firestore rules deny collection listing and expose only unexpired, non-revoked token documents.
- The invoice page is rendered by the Worker and supports browser Print / Save as PDF. It does not use Firebase Cloud Functions or require a Blaze plan.
- Deploy the Worker and matching Firestore rules together before enabling public invoice links in production.
