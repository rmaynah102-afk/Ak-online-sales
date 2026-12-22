# AK Sale Professional — Native Architecture (မြန်မာ)

ဒီစာတမ်းသည် Native Android နှင့် နောက်ပိုင်း Windows Native client ကို အပိုင်းလိုက်တည်ဆောက်ရာတွင် လိုက်နာရမည့် design contract ဖြစ်သည်။ လက်ရှိ 2.1.317 POS/Login ကို အစားမထိုးသေးပါ။ Production Firestore schema သို့မဟုတ် Firebase deployment ကို ဤစာတမ်းတစ်ခုတည်းအပေါ်မူတည်၍ မပြောင်းရ။

## 1. အခြေခံ Architecture

- UI: Kotlin + Jetpack Compose; screen များသည် ViewModel/StateFlow မှ state ကိုသာဖတ်ပြီး UI မှ database/Firebase ကို တိုက်ရိုက်မခေါ်ရ။
- Data layer: Repository တစ်ခုစီက Local Room နှင့် Remote adapter ကို ထိန်းချုပ်မည်။
- Local source of truth: Product, sale, purchase, stock ledger စာရင်းများကို app က Room မှသာဖတ်မည်။ Internet မရှိလည်း local read/write အသုံးပြုနိုင်ရမည်။
- Sync: Android ProductRepository နှင့် Windows SqliteProductStore နှစ်ခုလုံးသည် product mutation နှင့် sync_outbox operation ကို local database transaction တစ်ခုတည်းတွင် သိမ်းပြီးဖြစ်သည်။ Queue တွင် operationId, shopId, entity, payload, PENDING/RETRY/SYNCED status, attempts, lastError ပါသည်။ Android/Windows local Outbox tests PASS ဖြစ်ထားသည်။ Outbox သည် local only ဖြစ်ပြီး WorkManager/Firestore transport, token renewal, server-side idempotent apply, conflict resolution မတည်ဆောက်ရသေး။
- Remote adapter: လက်ရှိ Firebase Auth identity, shop membership, license, Firestore Rules နှင့် shops/{shopId}/pos/{collection}/records/{documentId} data contract ကို စစ်ဆေးပြီးမှ ချိတ်မည်။ Legacy appData blob ကို တိုက်ရိုက်မပြောင်းရ။
- Owner/Admin: Owner Control Center နှင့် shop-user permission သည် server-side rules ဖြင့်အတည်ပြုရမည်။ Client screen ကိုဖျောက်ထားရုံဖြင့် security မဖြစ်နိုင်။

## 2. Database Data Integrity

Room entities နှင့် Firestore documents တို့အတွက် တူညီသည့် logical fields ကိုအသုံးပြုရန်။

- Every business row: id, shopId, branchId, createdAt, updatedAt, createdBy, syncState, schemaVersion.
- ID ကို device နှစ်ခုကြား collision မဖြစ်စေရန် UUID/ULID သုံးရန်။ Document ID ကို update retry လုပ်ရာတွင် မပြောင်းရ။
- Money: MMK ကို integer Long အဖြစ်သိမ်းရန်။ Floating point Double ဖြင့် ငွေကြေးတွက်ချက်မှု မလုပ်ရ။
- Quantity: floating point အစား milli-unit integer (quantityMilli) ဖြင့်သိမ်းရန်။ UI တွင် unit အလိုက် format ပြန်လုပ်ရန်။
- Stock: stockMovements ledger သည် audit source ဖြစ်ရမည်။ Stock balance သည် opening balance + movement sum နှင့်ပြန်စစ်နိုင်ရမည်။ Sale/purchase နှင့် movement ကို DB transaction တစ်ခုတည်းတွင်ဖန်တီးရန်။
- Duplicate prevention: Sale/receipt/payment တစ်ခုစီတွင် immutable operationId ရှိရမည်။ Sync retry သည် operationId တူလျှင် document ကိုထပ်မဖန်တီးရ။
- Unique business keys: Product SKU သည် shop အတွင်း unique ဖြစ်ရမည်။ Barcode index သည် shop အလိုက်ရှာနိုင်ရမည်။
- Delete: အရောင်းစာရင်းနှင့် audit များကို hard-delete မလုပ်ဘဲ archive/void/refund workflow ဖြင့်ထိန်းရန်။

## 3. Offline Sync Contract

1. User action ဖြစ်သည်နှင့် local Room transaction လုပ်ပြီး UI ကို local result ချက်ချင်းပြမည်။
2. တူညီသော transaction ထဲတွင် outbox row ထည့်မည်။ Network ကိုစောင့်၍ sale button မပိတ်ထားရ။
3. WorkManager သည် connectivity constraint နှင့် exponential backoff ဖြင့် pending rows ကိုပို့မည်။
4. Remote write သည် operationId အပေါ် idempotent ဖြစ်ရမည်။ Server confirmation ပြန်လာမှ outbox ကို synced လုပ်ရမည်။
5. Conflict သည် silent overwrite မဖြစ်ရ။ Product metadata, price, stock movement, license တို့အတွက် conflict policy သီးခြားရှိရမည်။
6. Multi-device offline sales ကြောင့် ဆိုင်တူ stock ကို အပြိုင်ရောင်းသွားနိုင်သည်။ Offline အချိန်တွင် global stock lock မဖြစ်နိုင်သောကြောင့် sync အချိန် server-side validation နှင့် discrepancy report ထုတ်ရမည်။
7. User logout / license expiry ဖြစ်သော်လည်း local unsynced sales ကို မဖျက်ရ။ Sync ပြန်လုပ်ရန် signed-in authorized session လိုအပ်မည်။

## 4. Login, Role နှင့် Tenant Security

- လက်ရှိ Firebase Auth identity နှင့် verified owner identity ကို ထိန်းသိမ်းရန်။ Native build အတွက် fake login/password backend အသစ် မတီထွင်ရ။
- Shop ID ကို user input / local preference မှ security boundary အဖြစ်မယုံကြည်ရ။ Verified membership / token claims / server rules မှရယူပြီး validate လုပ်ရန်။
- Shop data တိုင်းတွင် shopId ရှိရမည်။ Query တိုင်း tenant scope ဖြင့်ကန့်သတ်ရမည်။
- Role permission ကို Firestore Rules တွင် validate လုပ်ရမည်။ Client သည် price/cost fields မပြရန် UI အပြင် Rules တွင်လည်း စစ်ရမည်။
- Firebase App Check သည် Auth နှင့် Rules ကို အစားမထိုးဘဲ app/backend abuse ကိုကာကွယ်သည့် ထပ်ဆောင်းအလွှာအဖြစ်သာထည့်ရန်။
- License expiry ကို device clock တစ်ခုတည်းဖြင့်မဆုံးဖြတ်ရ။ Server timestamp/time ကို အာဏာပိုင် source အဖြစ်သုံးရန်။

## 5. 50-Shop Free Beta Capacity

လက်ရှိ Firebase Firestore free quota သည် database တစ်ခုလျှင် 1 GiB stored data, 50,000 reads/day, 20,000 writes/day, 20,000 deletes/day နှင့် 10 GiB outbound/month ဖြစ်သည်။ 50 ဆိုင်အတွက် ထိုပမာဏကို အာမခံချက်/ဆိုင်တစ်ဆိုင်စီ quota ဟုမယူဆရ။ စုပေါင်း quota ဖြစ်သည်။

- Realtime listeners မလိုသည့်အချိန် unsubscribe လုပ်ရန်။
- Product catalog ကို local Room cache မှဖတ်ပြီး version/revision ကွာမှသာ delta sync လုပ်ရန်။
- Every keystroke / screen open တိုင်း Firestore read မခေါ်ရ။
- Batch size, retry, backoff နှင့် daily quota monitoring ထည့်ရန်။
- Usage က free quota နီးလာလျှင် owner dashboard alert ထုတ်ရန်။ Billing account မချိတ်ထားဘဲ paid services သို့မဟုတ် Cloud Functions မရှိမဖြစ်လိုသည်ဟု မယူဆရ။
- 50 shops ကို free tier နဲ့ unlimited 24/7 multi-device sync လုပ်နိုင်မည်ဟု မကတိပေးရ။

## 6. Build Order — မကျော်ရမည့် Gate များ

### A. Android foundation
Build reproducible, Room schema, database migrations, DAO tests, product CRUD, search, archive, CSV import/export, no data loss on restart.

Gate: GitHub Actions build + unit/instrumentation tests pass.

### B. Existing login & shop context
Firebase Auth adapter, retrieve member/role/license, owner/shop/staff route guards, token refresh, logout/session restore.

Gate: test owner, manager, cashier, employee; cross-shop read/write denied.

### C. Offline sync
Outbox, WorkManager, idempotent cloud writes, retry/backoff, conflict logs, data migration preview/import.

Gate: airplane-mode sales/product changes, app restart, reconnect, duplicate sync, two-device conflict tests.

### D. POS transaction core
Sales, sale lines, payments, purchases, receiving, stock movement ledger, refunds, debt, cash close, audit trail.

Gate: accounting reconciliation tests, concurrent stock tests, round-trip import/export.

### E. Receipt, printer and scanner
Receipt template engine, Myanmar font raster output, PDF save, reprint/copies, Bluetooth Classic, Wi-Fi TCP, USB OTG, camera barcode / keyboard scanner.

Gate: test real 58mm and 80mm printers, Android 12+ permissions, real Myanmar-language paper output. Never assume printer support from emulator test.

### F. Windows Native & rollout
Windows Native preview ကို `native/windows-app` အောက်တွင် .NET 10 LTS + C# + WinUI 3 + Windows App SDK 2.7.2 + SQLite ဖြင့် စတင်ထားသည်။ Local Product Catalog add/edit/archive/restore နှင့် shop-scoped search ပါဝင်သည်။ Firebase Auth/Cloud Sync၊ POS transactions၊ printer နှင့် Android shared repository မချိတ်ရသေးပါ။ နောက်အဆင့်တွင် MVVM, shared logical data contract, Windows printer drivers နှင့် network ESC/POS ကို တည်ဆောက်မည်။

Gate: independent Windows installer, update/signing, backup/restore, 50-shop pilot checklist, telemetry and rollback plan.

## 7. Printer Research Direction

- ESC/POS command transport is separate from receipt rendering.
- Android transport candidates include Bluetooth Classic SPP, Wi-Fi/LAN TCP 9100 and USB OTG. Android 12+ Bluetooth Connect/Scan permissions must be requested correctly.
- Myanmar text cannot be assumed to exist in a printer's resident font. Render the full receipt (including Burmese glyphs, logo, QR and barcode) to a monochrome bitmap and send raster data; verify line width, darkness, paper feed and cutter per printer model.
- Evaluate open-source library license, maintenance, Android API compatibility, USB behavior and image output before adopting. No printer library has been integrated into the Native preview yet.

## 8. Verified Build Baseline (2026-12-23)

- Android Native: API 37, AGP 9.1.1, Gradle 9.3.1, Kotlin Compose plugin 2.4.20, KSP 2.3.16, Room 2.8.5. Room/numeric unit tests, Debug APK build, checksum and artifact upload passed in CI run 51128870350 (artifact 17577790687; APK SHA-256 `6053d66310477dbd3312a84706cd762abcdb0c75b86ec485e2eac585a5af13a1`). Real device testing, Firebase registration and release signing remain incomplete.
- Windows Native: .NET 10 LTS, WinUI 3, Windows App SDK 2.7.2 and SQLite. SQLite tests, build, self-contained x64 publish, 523-file checksum verification and artifact upload passed in CI run 51128870648 (artifact 17577717247). It remains unsigned and unpackaged, not a customer installer.
- Existing 2.1.317 source/security, Firestore Rules emulator and Cloudflare Worker tests are a separate regression gate; the two native build runs above did not execute that legacy regression suite.

## 9. External Research References

Official Android:
- Offline-first architecture: https://developer.android.com/topic/architecture/data-layer/offline-first
- Architecture recommendations: https://developer.android.com/topic/architecture/recommendations
- Room persistence: https://developer.android.com/training/data-storage/room
- Bluetooth permissions: https://developer.android.com/develop/connectivity/bluetooth/bt-permissions
- WorkManager: https://developer.android.com/topic/libraries/architecture/workmanager

Official Microsoft Windows:
- WinUI 3: https://learn.microsoft.com/en-us/windows/apps/winui
- WinUI desktop architecture patterns: https://learn.microsoft.com/en-us/windows/apps/develop/architecture-patterns
- SQLite local storage: https://learn.microsoft.com/en-us/windows/apps/develop/data-access/sqlite-data-access
- Windows printing APIs: https://learn.microsoft.com/en-us/windows/desktop/printdocs/printdocs-printing

Firebase:
- Firestore quotas: https://firebase.google.com/docs/firestore/quotas
- Firebase pricing plans: https://firebase.google.com/docs/projects/billing/firebase-pricing-plans
- Firestore security: https://firebase.google.com/docs/firestore/security/overview
- Security Rules checklist: https://firebase.google.com/support/guides/security-checklist
- App Check: https://firebase.google.com/docs/app-check

Printer candidates (must be independently tested):
- DantSu ESC/POS Android: https://github.com/DantSu/ESCPOS-ThermalPrinter-Android
- escpos-coffee: https://github.com/anastaciocintra/escpos-coffee

YouTube learning references reviewed:
- Room + Compose + offline CRUD: https://www.youtube.com/watch?v=fy5q9G0XjfY
- Room + Kotlin + Compose CRUD course: https://www.youtube.com/watch?v=ueCxfv--2oU
- Offline-first Android architecture example: https://youtu.be/mxUA3gY1HCk
- Microsoft .NET Conf — building Windows apps with WinUI 3: https://www.youtube.com/watch?v=sYBCFTRmHOA

These are reference materials, not proof that AK Sale features are implemented or tested.

## 10. Product Contract Adapter — Stage 2

Native databases use integer-safe local fields; the adapter must map to the legacy POS wire schema without inventing new Firestore field names.

| Local native field | Legacy product document field | Conversion |
|---|---|---|
| name | name | direct |
| sku | sku | direct |
| category | category | direct |
| unit | unit | direct |
| stockMilli | stock | divide by 1,000 |
| alertMilli | alert | divide by 1,000 |
| currencyCode | currencyCode | MMK or CNY |
| retailPriceMinor | retail | MMK ÷ 1; CNY ÷ 100 |
| wholesalePriceMinor | wholesale | MMK ÷ 1; CNY ÷ 100 |
| imageUrl | imageUrl | direct (only approved URL / image data format) |
| imagePath | imagePath | direct |
| archived | archived | direct |

Sensitive cost is **not** part of the generic product document. The existing POS uses the separate `productCosts` collection; Native cost data must be uploaded only through a separate owner/manager-authorized route and tested against the Firestore Rules.

Stock is not just a number. Every sale/receive/adjustment must create a matching `stockMovements` record and audit event in the same local transaction. Remote stock balance changes need an idempotent operation ID and server-side reconciliation. This is not implemented yet.

Stage 2 CI pass (2026-12-23):
- Android tests + API 37 Debug APK + checksum: run 51128870350; artifact 17577790687.
- Windows SQLite tests + x64 self-contained Preview + checksum: run 51128870648; artifact 17577717247.
- 2.1.317 source, Firestore Rules emulator, Cloudflare Worker and POS regression remains a separate CI gate; do not infer it passed from native-only runs.

## 11. Stage 3 — Authentication / Shop Access Contract

### Identity resolution (must mirror the current production rules)

1. Platform Owner: exact configured owner email, email_verified true, sign_in_provider google.com. Access is only to the owner's own control-center identity; do not grant generic cross-tenant access.
2. Primary Shop Owner: authenticated UID is the license/shop UID and has an active, unexpired license. If a verified custom claim shopId/shopRole is present, it must match server-side license/membership state.
3. Secondary Shop Owner: verified membership in `shopMembers/{uid}`, `role=owner`, `status=active`, matching shopId, and that shop's active license.
4. Manager/Cashier/Employee: verified identity + exact active `shopMembers/{uid}` record with matching role and shopId + active shop license.
5. Merchant Code staff: separate Worker-managed identity with `merchantStaff=true`; preserve the existing code/slot/revocation contract. Do not allow this account through generic Google-member admission.
6. Any missing, suspended, expired, mismatched or unknown identity must fail closed.

### Effective permission matrix

This matrix is the current Firestore POS Rules baseline. Enforce it both in UI and at the trusted write boundary; UI-only hiding is not security.

| Collection / action | Owner | Manager | Cashier | Employee |
|---|---|---|---|---|
| products read | yes | yes | yes | yes |
| products create/delete | yes | yes | no | no |
| product price/metadata update | yes | yes | no | no |
| product stock-only update | yes | yes | yes | yes |
| productCosts / saleCosts | yes | yes | no | no |
| sales read | yes | yes | yes | yes |
| sales create | yes | yes | yes | yes |
| sales update/delete | yes | manager-only | no | no |
| purchases read/create/update | yes | yes | no | no |
| people read/create/update | yes | yes | yes | no |
| payments read | yes | yes | yes | no |
| payments create/update | yes | yes | no (direct POS Rules) | no (direct POS Rules) |
| expenses / adCampaigns | yes | yes | no | no |
| stocktakes / refunds / cashClosings / auditLogs | yes | yes | rules-specific stock movement / audit only | rules-specific sale out / audit only |
| shop profile / branches | yes | manager where Rules allow | limited shop workspace metadata only | no |

Important: the versioned callable Workspace API and direct POS Firestore collection rules do not expose identical write capability. In direct POS Rules, cashier can read payments but cannot create/update payment records; the versioned callable workspace currently permits cashier writes to its payments array. Never treat the two APIs as one combined permission table. Keep those permission paths distinct until a single Native repository has explicit integration tests for each write operation.

### Android Firebase bootstrap blocker

The Native Android preview currently has applicationId `com.aksale.nativeapp`, while the repository's existing Firebase Android registration in `google-services.json` is for `com.ak.hardware.sales`. The existing OAuth certificate hash is tied to that registered package and a specific signing certificate. A Google Sign-In token also needs the matching web/server OAuth client ID and registered Android SHA-1/SHA-256 certificate fingerprints. Therefore no Firebase Auth plugin/dependency or Google sign-in UI should be marked production-ready until Firebase Console registration and signing identity are resolved.

For Android, current Firebase docs use Firebase Android BoM 35.3.0 / Auth 25.0.0 and Credential Manager dependencies; Google sign-in requires a valid server/web client ID and configured SHA certificate fingerprints. Follow the official docs rather than hardcoding a stale client ID:
- https://firebase.google.com/docs/auth/android/google-signin
- https://firebase.google.com/docs/android/setup

### Stage 3 acceptance tests
- Verified platform owner accepted; wrong email/provider rejected.
- Primary owner with active license accepted; expiry/suspension rejected.
- Secondary owner and every staff role must match membership shopId + role + status.
- Merchant Code staff must use the existing Worker mechanism only.
- Cross-shop data access denied even if a user forges local shopId.
- Cost/stock-sensitive reads restricted to role.
- Membership revocation and license expiry take effect on next server authorization check.
- No plaintext password, service-account key, refresh token or OAuth client secret stored in local DB or logs.

### Stage 3 status

Identity/role contract is documented from the existing production code and Firestore Rules. Android and Windows local Native access-policy projections are implemented with unit tests; they are advisory UI controls only. Native Firebase login, Google OAuth registration for the Native package, and shop-context/token adapter are **not implemented**. The external Firebase Console package/SHA/OAuth configuration remains a prerequisite; do not bypass it with a fake login.
