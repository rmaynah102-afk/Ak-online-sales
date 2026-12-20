# AK Sale POS 2.0

Myanmar-first shop management system for AK Hardware & Electrical.

## Account model

- Platform Owner signs in with Google using the configured Owner Gmail (`painglin102@gmail.com`); Android uses the Firebase Authentication native Google plugin and the registered Android package/signing identity.
- Only Platform Owner can create shop-owner accounts.
- Platform Owner creates a pending invitation using the shop name, Google Gmail, package and expiry date; no shop-owner password is created by the Platform Owner.
- Shop owners sign in with the invited, verified Google Account. The first successful Google login claims the pending invitation.
- A shop-owner Google Account must match the invited Gmail; an uninvited Google Account is rejected.
- Each shop owner can create up to 3 staff accounts.
- New staff sign in with their own Google account and a one-time owner-generated invitation code; no separate staff password is required. Legacy Merchant Code/password records are retained for compatibility, but the legacy login and account-creation panel are hidden in the current release.
- Staff roles: manager, cashier and employee.
- Each shop's POS data is stored under its own shop UID.
- Platform Owner controls subscription activation, suspension and expiry.
- Expired or suspended accounts are locked; existing data is retained.

## Subscription periods

| Period | Price |
|---|---:|
| 30 days | 30,000 MMK |
| 90 days | 90,000 MMK |
| 180 days | 180,000 MMK |
| 365 days | 360,000 MMK |

Payments are handled outside the app. There is no in-app KPay, WavePay or payment screenshot flow.

## Backend

- Firebase Authentication and Firestore are authoritative for accounts and shop data.
- Firestore Rules enforce tenant isolation and role permissions.
- Platform Owner creates both owner-Gmail invitations directly through Firestore transactions and Firestore Rules; new shop owners use Google Login only and no owner-set password. Google-verified employee invitations also use Firestore transactions and same-shop tenant rules. The Cloudflare Worker is used for public invoice links and retained legacy staff endpoints.
- Worker health endpoint: `/health`.
- Worker public endpoint: `https://ak-sale-backend.painglin102.workers.dev`.
- The Worker does not store Firebase service-account credentials.

## POS features

Products, Hardware/Electrical categories, SKU, camera Barcode/QR scanning, cost/retail/wholesale prices, stock, low-stock alerts, sales, purchases, customers/suppliers, payments, expenses, CSV export, Print/PDF, JSON backup/restore, Bluetooth/Wi-Fi ESC/POS and Android System Print, 1080×1080 social advert creation and Viber/TikTok share-sheet handoff. Product bulk CSV import is also available for up to 2,000 new products per run; it validates required name/SKU fields, numeric values and duplicate SKUs, imports in safe batches, records opening-stock movements, and writes audit entries. Existing SKUs are rejected rather than overwritten. The same product area can export a low-stock reorder CSV containing current stock and alert thresholds, with a blank order-quantity column for supplier ordering.

## Owner access

- Owner login uses the original Google provider identity, not a newly assumed email/password account.
- Owner opens their own POS workspace first, scoped to the Owner UID, and can switch to the separate Control Center.
- The Owner's own POS workspace is license-exempt only for that same Owner UID; other shops remain independently licensed and isolated.

## Android build

GitHub Actions builds a signed production APK when the release signing key is configured; otherwise the workflow produces a debug test APK. A signed public Release is published only after the same source commit passes regression tests. The Android APK includes native Bluetooth Classic ESC/POS and Wi-Fi RAW TCP 9100 printing, plus Android/System Print fallback. The exact printer model, paper width and Bluetooth pairing still require an on-device test.

## Release checks

The repository CI validates JavaScript, POS workflows, Cloudflare Worker authentication, Firestore security rules and signed APK packaging. Actual Google login on both owner accounts, staff login, Bluetooth/Wi-Fi printer hardware, scanner models, offline multi-device synchronization and install/update behavior still require real-device acceptance testing before national rollout.


Owner sign-in is available directly on the login screen through the always-visible Google Owner button; selecting the login type is not required for Platform Owner access.

### Checkout and receipt improvements
- USB/Bluetooth keyboard-wedge barcode scanners can enter a SKU/barcode and add the matching item to the sale cart on Enter; the camera scanner remains available.
- Checkout records cash, KPay, WavePay, MMQR, bank transfer, credit, or partial payment method.
- Receipt print actions write a staff audit event with sale ID, printer type/name, paper size, mode, and copy count.
- Android system printing uses the native Android Print Service and passes the selected paper dimensions; direct Bluetooth ESC/POS and Wi-Fi TCP 9100 remain available for supported printers.
- Web/desktop printing continues through the browser print dialog.

### Daily cash and digital payment reconciliation
- Checkout and partial payments record the actual collection channel: cash, KPay, WavePay, MMQR or bank transfer.
- Customer debt repayments and supplier payments record their collection/payment channel.
- Purchase payments and expenses record whether they were cash or digital.
- Daily closing separates cash received/spent from digital received/spent; the counted-cash difference is calculated against expected physical cash.
- Legacy records without a payment channel are treated as cash for backward compatibility. Full refunds record the actual payout method (cash, KPay, WavePay, MMQR or bank transfer); daily closing separates cash refunds from digital refunds and subtracts only cash refunds from expected physical cash.
- Products support a shop-defined unit (for example pcs, kg, g, litre, metre, feet, roll, bottle or pack). Fractional quantities are supported to three decimal places for sales, purchases, stocktake and refund inventory restoration. CSV import/export carries the unit field.

### Online invoices
- Sales history can create a shareable read-only invoice URL through the Cloudflare Worker; it does not require paid Firebase Cloud Functions.
- Public invoice tokens are random 192-bit values; only their SHA-256 hashes are stored in Firestore. Links expire after 30 days.
- Firestore rules allow a single token-document read only, deny collection listing, and require the invoice snapshot to match a real sale in the same active shop.
- Public invoices show shop details, item lines, totals, paid amount and balance; customer phone numbers and internal purchase costs are not exposed.
- The public Worker page supports browser Print / Save as PDF. Cloudflare Worker and Firestore rules must be deployed before this feature works in production.


### Passwordless Google account rollout
- New shop owner accounts use two Platform Owner-approved Google accounts attached to the same shop: primary owner Gmail and secondary owner Gmail. Both are verified through Google sign-in and receive the same shop owner role and tenant-scoped shop data.
- New employee invitations use a Google email plus a one-time invitation code; employees sign in with Google and do not set a separate password. Legacy Merchant Code accounts remain in the data for compatibility, but the password-based staff panel is hidden in the new interface.
- The Platform Owner controls both owner Gmail approvals from the shop creation form. Shop owners cannot self-approve a second owner Gmail.


### Offline operation and sync boundaries
- Sign in with the approved Google account while online at least once on each device. Firestore local persistence then keeps the shop-scoped records available for supported offline POS actions.
- Offline sales, normal purchases, purchase-order creation, customer/supplier debt payments, customer/supplier records, expenses, stocktakes, full refunds, and cash closing can be queued locally and synchronized when connectivity returns.
- Receiving a purchase order is online-only because it applies a stock increase under a server-confirmed transaction. Platform Owner account provisioning, staff Google invitations/verification, license changes, cloud backup/restore, marketplace publishing, invoice-link creation, and APK updates require connectivity.
- Offline transactions are device-local until synchronization. Two disconnected devices can both sell from stale cached stock; queued stock increments synchronize, and the owner must check for negative stock / reconcile inventory after devices reconnect. Offline mode does not guarantee live stock coordination between disconnected devices.
- Bluetooth ESC/POS printing can work without internet once the paired printer profile is saved on that device. Wi-Fi printer printing requires the printer and Android device to be reachable on the same local network. Android System Print depends on an installed/available print service.


### Checkout discounts and employee reporting
- Each sale can apply a fixed MMK discount. The value is checked against the subtotal, saved on the receipt and audit record, deducted from the net sale total, and included in profit calculation.
- Owner and manager reports include sales, discounts, paid/balance amounts and sales totals grouped by cashier. The same employee summary is included in the Excel workbook.

### Android update behavior
- The in-app Update checker compares the installed release tag with the latest signed GitHub Release and opens the APK download. Android still requires the user to confirm installation; the app does not silently replace its own APK. Live automatic JavaScript replacement is not enabled in this release.
