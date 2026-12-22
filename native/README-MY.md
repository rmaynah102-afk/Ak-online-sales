# AK Sale Native App Roadmap (မြန်မာ)

## လက်ရှိအခြေအနေ

`native/android-app` သည် Android Native (Kotlin + Jetpack Compose) ဖြစ်ပြီး `native/windows-app` သည် Windows Native (C# + WinUI 3) သီးခြား Preview projects ဖြစ်သည်။ `v2/index.html` / Capacitor APK 2.1.317 ကို အစားမထိုးသေးပါ။ လက်ရှိ APK ၏ Login နှင့် POS ကို မပြောင်းဘဲ Native နှစ်မျိုးလုံးကို သီးခြားတည်ဆောက်စမ်းသပ်နေသည်။

ပထမဆုံး Native preview တွင် -
- Room / SQLite local database
- Product add / edit / archive / restore CRUD
- Product name, SKU, barcode, category ဖြင့် Room Flow search
- Shop-scoped SKU uniqueness နှင့် barcode index
- Search result အများဆုံး 200 ခု ပြခြင်း
- MMK ကို integer Long၊ quantity ကို 1/1000 unit integer အဖြစ်သိမ်းခြင်း
- Preview database v1 → v3 migration (old rows converted; v3 adds a durable local sync_outbox)
- Internet မရှိချိန် local catalog အသုံးပြုနိုင်ခြင်း
- Android/Windows နှစ်မျိုးလုံးတွင် Product Add/Edit/Archive/Restore ကို Local DB transaction + sync_outbox record အတူသိမ်းခြင်း
- Pending/Retry/Synced state, attempts/error, pending local sync count ပြခြင်း; Cloud endpoint/Worker မချိတ်ရသေးကြောင်းရှင်းလင်းပြခြင်း

Native catalog preview ကို local-only `LOCAL_PREVIEW_ONLY` shop ID ဖြင့်သာ သီးခြားထားသည်။ ၎င်းသည် production shop account မဟုတ်၊ Cloud သို့ upload မလုပ်ပါ။

Architecture decisions နှင့် Build Gates ကို `native/ARCHITECTURE-MY.md` တွင် မှတ်တမ်းတင်ထားသည်။

## CI တွင်အောင်မြင်ထားသော Native Preview အပိုင်းများ (2026-12-22)

Android Native:
- API 37 / Android 17 target; AGP 9.1.1, Gradle 9.3.1, Kotlin Compose 2.2.10, KSP 2.3.4, Room 2.8.5.
- Room CRUD, shop-scoped unique SKU, search 200 cap, MMK integer နှင့် milli-unit quantity.
- DAO/v1→v4 migration, MMK/CNY decimal conversion, product payload cost exclusion, durable Outbox save/edit/archive/restore, duplicate-SKU rollback and negative stock/price validation tests PASS in CI run 51027005346.
- Android API 37 Debug APK + SHA-256 artifact PASS in CI run 51027005346 (artifact 17533836696; expires 2027-01-21; temporary CI artifact, not release installer).

Windows Native:
- .NET 10 LTS + WinUI 3 + Windows App SDK 2.7.2 + SQLite.
- Local Product Catalog add/edit/archive/restore, shop-scoped SKU search, MMK/quantity precision.
- Windows SQLite legacy-schema migration, tenant/catalog, CNY product payload, transactional Outbox retry and pending-count UI tests + self-contained x64 Preview publish/checksum PASS in CI run 51027005348 (artifact 17534735012; expires 2027-01-21; unsigned preview only).
- Windows Preview သည် unsigned/unpackaged build ဖြစ်ပြီး production installer မဟုတ်ပါ။

Legacy 2.1.317 POS regression, Firestore Rules emulator, Cloudflare Worker provisioning/auth and source checks PASS on the updated PR head in run 51026991665.

## မပြီးသေးသောအရာများ

ဤ preview ကို production POS သို့မဟုတ် ဆိုင် 50 အတွက် ဖြန့်ချိနိုင်သော APK ဟု မသတ်မှတ်ရ။ အောက်ပါအရာများ မပါသေးပါ -
- လက်ရှိ AK Sale Google / shop / staff login နှင့် role permission ချိတ်ဆက်မှု
- WorkManager မှ Firestore သို့ Firebase ID token သုံးပြီး Cloud Sync, idempotency, tenant checks, conflict resolution (local Outbox foundation ရှိ; remote sync မရှိသေး)
- လက်ရှိ Firestore product data ကို အန္တရာယ်မရှိဘဲ migrate/import လုပ်ခြင်း
- အရောင်း၊ အဝယ်၊ Stock Ledger၊ အကြွေး၊ စာရင်းစစ်နှင့် ဘောင်ချာ
- Bluetooth / Wi-Fi / USB ESC-POS printer integration
- Camera barcode scanning
- Product photo object storage migration
- Native Windows အတွက် Firebase login/cloud sync, sales/purchases/ledger, printer and barcode modules
- Signed MSIX/installer, update service and backup/restore on Windows

## တည်ဆောက်မှုစည်းမျဉ်း

1. လက်ရှိ `2.1.317` production code ကို Native preview အတွက် မဖျက်၊ မပြောင်း။
2. Authentication ကို မိတ္တူအသစ်တီထွင်မည့်အစား လက်ရှိ Firebase Auth identity, shop membership နှင့် license rules ကို စစ်ဆေးပြီးမှ ချိတ်ဆက်။
3. Local SQLite သည် offline-first source of pending changes ဖြစ်မည်။ Sync သည် idempotent operation ID, server timestamp, tenant/shop ID နှင့် conflict policy ပါရမည်။
4. Product, sale, purchase, stock movement တို့ကို transaction များဖြင့် သိမ်းပြီး stock balance ကို ledger နှင့် reconcile လုပ်နိုင်ရမည်။
5. Firestore/R2/Worker binding မတပ်ဆင်ရသေးဘဲ cloud photo upload သို့မဟုတ် production endpoint ဖွင့်မထားရ။
6. Android build, unit tests, emulator tests နှင့် physical printer/device tests အောင်မြင်မှသာ release candidate သတ်မှတ်။
7. Windows Native client ကို .NET 10 LTS / WinUI 3 သီးခြား project အဖြစ် စတင်ထားသည်။ Android နှင့် တူညီသော backend contract ကို Cloud ချိတ်မီ integration tests ဖြင့်အတည်ပြုရမည်။

## အဆင့်လိုက် ဆောင်ရွက်ရန်

- A: Native Android build reproducible ဖြစ်စေပြီး local database tests ထည့်ရန်။
- B: Existing Firebase login/token ကို သီးခြား adapter ဖြင့် ချိတ်ပြီး shop/user permission စစ်ရန်။
- C: Product data import/export နှင့် offline sync protocol ကို emulator tests ဖြင့် စစ်ရန်။
- D: Sales/purchases/stock/receipt transaction modules တည်ဆောက်ရန်။
- E: Printer and barcode hardware integration tests.
- F: Windows cloud/auth integration, signed installer/update, shared API contract, 50-shop beta rollout and monitoring.

## Stage 2 — Native Product Data Contract (2026-12-22, CI PASS)

Android API 37 and Windows x64 Native Preview builds are green on PR #50:
- Android CI: https://github.com/rmaynah102-afk/Ak-online-sales/actions/runs/51027005346
- Windows CI: https://github.com/rmaynah102-afk/Ak-online-sales/actions/runs/51027005348
- Legacy POS / Rules / Worker CI: https://github.com/rmaynah102-afk/Ak-online-sales/actions/runs/51026991665

Native product storage now uses:
- stockMilli / alertMilli: quantity multiplied by 1,000, stored as integer.
- currencyCode: MMK or CNY.
- retailPriceMinor / wholesalePriceMinor / costPriceMinor: MMK uses factor 1; CNY uses factor 100.
- imageUrl / imagePath.
- product SKU unique within shop; search maximum 200 results.
- Android Room schema v4 includes migration from earlier preview schemas.
- Windows SQLite schema migration renames the old MMK-only price columns and adds currency, alert and image metadata without deleting product rows.

**Legacy POS compatibility contract:** generic product upload payload maps to legacy field names `name`, `sku`, `category`, `unit`, `stock`, `alert`, `currencyCode`, `retail`, `wholesale`, `imageUrl`, `imagePath`, and `archived`. Quantity is converted from milli-units and CNY prices from minor-units at the adapter boundary. Purchase cost is deliberately excluded from the generic Product payload. The existing POS stores cost separately in `productCosts`; Native cost sync must be an owner/manager-only operation after permission tests.

Both platforms have a **local-only Outbox**. No WorkManager/Firestore transport has been enabled. Pending entries are not yet uploaded. Do not tell a shop that Cloud Sync is working until Stage 4 passes.

## Stage 3 — Authentication / Shop Permission: prerequisites and implementation order

The Native Preview is not yet connected to Firebase Authentication. Before enabling sign-in:
1. Resolve the commercial package ID and update path. Current Native preview package is `com.aksale.nativeapp`; the repository's existing `google-services.json` is registered for `com.ak.hardware.sales`. They are not interchangeable.
2. Register the actual Native Android package in Firebase, enable Google provider, add debug/release SHA-1 and SHA-256 certificate fingerprints, then download the matching `google-services.json`. Do not copy the current JSON to the Native package.
3. Use Android Credential Manager + Google ID token + Firebase Auth. The current Firebase guide requires the server/web OAuth client ID in `setServerClientId` and requires the Android SHA certificate fingerprint to be registered.
4. Preserve current role resolution: Platform Owner = verified Google identity for the designated owner; shop owner = Google-verified identity + active license; Google staff = active `shopMembers` membership + verified identity; Merchant Code staff = existing Worker-managed `merchantStaff` flow. Never treat Merchant Code staff as an ordinary Google member.
5. Obtain a Firebase ID token from Firebase Auth and call the existing trusted server-side permission path. The client must not make its own shopId/role claims or trust local values as an authorization boundary.
6. Verify owner/manager/cashier/employee capabilities against Firestore Rules and callable functions. Cost and profit fields remain restricted to owner/manager. License expiry and revocation must be checked against server-side state, not device time alone.
7. Add emulator tests for missing license, expired license, suspended member, removed member, incorrect shopId, role mismatch, cross-shop reads/writes and owner-only cost access.

External Firebase Console setup and Google OAuth registration are not performed by this branch. Until those settings are complete, keep the Native Login button disabled or show a clear setup-required message; never fake a successful login.

References:
- Firebase Android Google sign-in and Credential Manager: https://firebase.google.com/docs/auth/android/google-signin
- Firebase Android setup and current BoM: https://firebase.google.com/docs/android/setup
- Existing Auth/role/rules remain the source of truth in `v2/index.html`, `functions/index.js`, `cloudflare/worker.js`, and `firestore.rules`.


Stage 3 local access-policy projection has been added to Android `NativeShopAccessPolicy` and Windows `NativeShopAccessPolicy`. It mirrors current roles for UI capability decisions and has unit tests. It is not an authentication provider and does not replace Firestore Rules. Google Login / Merchant Code authentication is not connected yet.

Firebase registration blocker: current Native package `com.aksale.nativeapp` differs from the existing Firebase Android app registration `com.ak.hardware.sales` in repository `google-services.json`. A Firebase Android app entry for the chosen Native package, matching Google OAuth config, SHA-1/SHA-256 fingerprints and final signing/update strategy must be confirmed before enabling Google Sign-In.