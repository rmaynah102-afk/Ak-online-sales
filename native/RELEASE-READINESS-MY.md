# AK Sale Professional — ရောင်းချ/ဖြန့်ချိရန် အဆင်သင့်ဖြစ်မှု Checklist

ရည်ရွယ်ချက်: AK Sale Professional ကို Android ဖုန်းများ၊ နောက်ပိုင်း Windows ကွန်ပျူတာများတွင် ဆိုင်အများအပြားအတွက် လုံခြုံစိတ်ချစွာ ရောင်းချ၊ တပ်ဆင်၊ အဆင့်မြှင့်၊ အကူအညီပေးနိုင်ရန်။

လက်ရှိအခြေအနေ (2026-12-23, PR head 1471c2b): 2.1.317 POS ကို Native client နှစ်ခုနှင့် သီးခြားထားသည်။ Native Android မှာ Product Catalog preview၊ Google/Firebase Auth source flow နှင့် product-only Firestore sync ရှိသည်။ Windows မှာ local Product Catalog preview သာရှိသည်။ PR #50 open/draft ဖြစ်ပြီး merge / Firebase production deploy မလုပ်ရသေးပါ။

## Latest QA Audit Snapshot (2026-12-23)

- [1,000-case Native QA matrix](QA-1000-TEST-MATRIX-MY.md) added: 20 domains × 10 workflows × 5 fault/data conditions. Every case starts as NOT RUN; the matrix is not evidence that those executions passed.
- Parser-specific test: 5/5 local unit tests passed; the CI parser step passed in run 51151955602. Full Android run was still executing at the time of this snapshot.
- Firestore Rules Emulator run 51151956125 passed; Firebase deploy steps were skipped. No production rules were changed.
- Existing 2.1.317 POS source/security run 51151955652 passed. These legacy POS regression checks do not count as Native POS checkout or printer acceptance.
- Windows Native preview build and setup installer passed in run 51150093019; code-signing steps were skipped and the UI remains catalog-only.
- Android run 51150076131 built the debug APK and signed APK/AAB, but the signer SHA-1 verifier could not parse the apksigner output. The verifier has now been replaced by a separately tested parser and expanded to check the AAB signing certificate too; run 51151955602 must pass before any signed Android artifact is accepted.

**Current release decision: BLOCKED.** Native checkout, purchase/receiving, customer/supplier ledgers, stock movement ledger, PDF/receipt rendering, native printer integration, camera scanner, full financial offline sync, Windows auth/cloud sync and Owner AI Maintenance runtime are not implemented and verified in both Native clients.

## 1. Release Status — လက်ရှိလုပ်ပြီး/မပြီး

| အပိုင်း | လက်ရှိအခြေအနေ | Release မတိုင်မီ လိုအပ်ချက် |
|---|---|---|
| AK Sale 2.1.317 POS regression | CI success | Existing real-device regression ထပ်စမ်း |
| 50-shop free-beta guard | Rules tests passed | Firestore production deploy ကို approval ရပြီးမှ |
| Native Android toolchain | Android Room/numeric tests and debug APK build passed in run 51150076131; signed APK/AAB build passed but post-build signer SHA-1 parser failed. Parser fixed and given 5 unit tests; parser step passed in run 51151955602. Remaining Room/release signature checks must pass before a signed candidate exists. | Complete the corrected signer verification, compare APK and AAB fingerprints to keystore + Firebase OAuth, then install/test on real Android devices. |
| Native Product catalog | Local Room CRUD; DAO/search/tenant scope/200 cap/numeric tests PASS | Explicit v1 migration fixture test, CSV/XLSX, import validation, images, 10k+ performance |
| Native Login / shop context | Android source contains Google Credential Manager to Firebase Auth, Firestore membership/license validation, Merchant Code Worker verification and session restore; Android CI checks source/policy. Windows Native login is not implemented. Real-device authentication is not yet verified. | Device tests for owner Gmail, invited shop-owner Gmail, Merchant Code staff, expired/revoked account, session persistence and offline resume; implement Windows auth. |
| Tenant separation / role authorization | Existing POS Firestore Rules/Worker regression PASS; Native client policy is advisory only | Native token-backed membership, server authorization and emulator cross-tenant tests |
| Offline sync | Android Room + Windows SQLite product outbox are local. Android manually syncs product/productCost with Firestore; Windows has no cloud transport. Sales/purchases/ledger outbox types are unsupported and no transaction sync exists. | WorkManager/background retry, server idempotency, tenant-scoped conflict queue, multi-device stock reconciliation, Windows sync and offline financial transaction tests. |
| Sales / purchases / ledger / debt | မတည်ဆောက်ရသေး | Transaction model and reconciliation tests |
| Receipt / print / scanner | Native preview မပါ | Real 58/80mm Bluetooth, Wi-Fi, USB, camera tests |
| Windows Native | .NET 10 + WinUI 3 + SQLite product catalog tests/build/publish and per-user x64 installer pass (run 51150093019; artifact 17586361383); installer checksum verified locally. Authenticode steps skipped. UI is local-preview-only. | Implement shop login/cloud sync, POS modules and printing; configure code-signing certificate and verify signed installer/update on clean Windows devices. |
| Release signing | Android keystore exists and keystore SHA-1 matches Firebase OAuth; APK/AAB were built but the verifier failed before upload. Windows installer is unsigned because certificate is absent. | Verify signed Android APK and AAB fingerprints and install/update; obtain Windows code-signing certificate and verify Authenticode signature. |
| Store / download distribution | မတည်ဆောက်ရသေး | Verified developer identity, stable release page, version history |
| Customer support / sales process | မတည်ဆောက်ရသေး | Burmese guide, demo, support channel, onboarding records |

## 2. Technical Release Gates (အောက်ပါအားလုံး PASS မဖြစ်မချင်း မရောင်းချရ)

### Gate A — Android foundation
- [ ] Final applicationId/package name တစ်ခုသတ်မှတ်ပြီး မပြောင်းတော့ရန်။
- [ ] versionCode တိုးစဉ်အလိုက်၊ versionName မှန်ကန်စွာထားရန်။
- [ ] Android 17 (API 37) support နှင့် Google Play target API requirement စစ်ရန်။
- [x] Room DAO unit tests: add, duplicate SKU reject, shop scoping, search, archive, restore (CI PASS)။
- [ ] Explicit migration test with real v1 fixture and exported Room schema.
- [ ] Room migration tests: v1 data မပျောက်ကြောင်း၊ stock/price conversion မှန်ကြောင်း။
- [ ] App force-close/restart ပြီး data မပျောက်ကြောင်း စမ်းရန်။
- [ ] 10,000+ product catalog search, scrolling, memory and startup performance စမ်းရန်။
- [ ] Burmese product names, Zawgyi/Unicode input policy and normalization tests။
- [ ] CSV import dry-run, duplicate SKU/barcode report, invalid-row report, rollback။
- [ ] Export file format, amount totals and row counts ပြန်စစ်ရန်။
- [ ] Encrypted backup/restore ပါမလာသေးမချင်း Android auto cloud backup ပိတ်ထားရန်။

### Gate B — Authentication, licensing and shop access
- [ ] Existing Firebase Auth flow ကို adapter ဖြင့်သာ ချိတ်ရန်; current 2.1.317 login ကို parallel ပြန်မရေးရ။
- [ ] Owner, shop owner, manager, cashier, employee role matrix အတိအကျ။
- [ ] ShopId/branchId သည် client input ပေါ်မူတည်ပြီး security boundary မဖြစ်စေရ။
- [ ] Cross-shop reads/writes denied test။
- [x] Local client-side owner/manager/cashier/employee capability projection added for Android/Windows; this is not a substitute for server Rules.
- [ ] License start/end, 5-day trial, monthly renewal, expired, suspended, restored test။
- [ ] Shop owner/staff revocation လုပ်လျှင် session အသစ်တွင် permission ပိတ်ကြောင်း။
- [ ] Password, access token, signing key ကို Firestore/plain text/logs ထဲမသိမ်းရ။
- [ ] Staff invite သည် one-time, expiry ပါပြီး owner revocation ရှိရမည်။
- [ ] Owner-set email password များကို plaintext မသိမ်း/မပို့ရ။ လက်ရှိ verified Firebase identity + invite flow နှင့် ကိုက်ညီအောင် အရင်ဆုံးဖြတ်ရန်။

### Gate C — Data sync and offline behavior
- [x] Android Room Product transaction + sync_outbox write ကို တစ်ခုတည်းသော DB transaction ထဲလုပ်ပြီး duplicate rollback tests PASS (51019330453)။
- [x] Windows SQLite Product transaction + sync_outbox write, retry state/attempt count tests PASS (51020702651)။
- [ ] Remote server က operationId တူလျှင် duplicate apply မဖြစ်စေသည့် idempotency။ (Local Queue သာပြီး; server မချိတ်ရသေး)
- [ ] Network ပြတ်၊ app ပိတ်၊ phone restart၊ token expire၊ network ပြန်ရ စမ်းသပ်ရန်။
- [ ] Retry/backoff, dead-letter/error queue and owner diagnostic screen။
- [ ] Multi-device offline stock conflict ကို silent overwrite မလုပ်ရ။
- [ ] Firestore read/write usage and quota alert ထည့်ရန်။
- [ ] Cloud write success / failure status ကို user နားလည်အောင် ပြရန်။

### Gate D — POS Accounting Integrity
- [ ] Sale, sale lines, payments, discount, returns/refunds, debt, customer ledger။
- [ ] Purchase order, goods received, supplier payments, expenses, cash close။
- [ ] Stock movements are audit source; stock balance reconciliation။
- [ ] Money = integer MMK; quantity = fixed precision integer။
- [ ] Transaction duplicate prevention, void/refund not hard-delete။
- [ ] Sales totals, cash/digital totals, debt balances and profit reconciliation tests။
- [ ] CSV/XLSX export totals must match screen totals and receipt totals.

### Gate E — Receipt / Hardware
- [ ] Receipt template supports 58mm / 80mm / custom width, logo, QR, barcode, discount, return, duplicate copies, print history, PDF.
- [ ] Myanmar Unicode text, line wrapping, bold, long product names tested on real printers.
- [ ] Bluetooth Classic SPP; Wi-Fi/LAN TCP 9100; USB OTG tested independently.
- [ ] Android 12+ Bluetooth permissions and USB permission dialog.
- [ ] Paper feed, auto cutter, drawer kick, reconnect and print retry.
- [ ] Camera barcode scanning works with rear camera and keyboard scanner fallback.
- [ ] Printer compatibility matrix by make/model/connection/firmware and known issues.

### Gate F — Windows Native
- [x] .NET 10 LTS + WinUI 3 + Windows App SDK 2.7.2 + SQLite local product catalog; self-contained x64 build/publish PASS (CI run 51015846652).
- [ ] Formal MVVM/ViewModel layer, automated SQLite tests and shared schema contract with Android.
- [ ] Existing shop identity, role permission and Cloud Sync integration.
- [ ] Full sales/purchases/stock/debt/report modules; keyboard-first workflow and high-density tables.
- [ ] Windows printer drivers, ESC/POS network and real 58/80mm receipt tests.
- [ ] Signed MSIX/installer, publisher certificate, update channel, uninstall/repair and backup/restore.
- [ ] Test supported Windows versions and publish minimum system requirements.

## 3. Android Distribution — ဘယ်လိုဖြန့်ချိမလဲ

### Pilot/testing (customer release မဟုတ်)
- Firebase App Distribution ဖြင့် invited testers / named groups ကို beta build မျှဝေနိုင်သည်။ Test release များသည် dashboard တွင် 150 days အထိသာ ရှိသည်; permanent public download link မဟုတ်။
- GitHub Actions artifacts များလည်း သက်တမ်းကုန်မည်။ လက်ရှိ preview artifact သည် temporary build output ဖြစ်ပြီး public sales link အဖြစ်မသုံးရ။
- 50-shop pilot အတွက် ဆိုင်တစ်ဆိုင်စီမှ owner + staff + devices စာရင်းကို အတည်ပြုပြီး tester limits / identity registration ကို စစ်ရန်။

### External APK distribution
- 2026 Android Developer Verification စနစ်တွင် Limited Distribution သည် အခမဲ့ဖြစ်သော်လည်း authorized devices 50 ခုသာ။ ဆိုင် 50 × device တစ်ခုထက်ပိုလျှင် မလုံလောက်နိုင်။
- Full Distribution သည် $25 one-time registration fee နှင့် identity verification လိုပြီး installs အရေအတွက်ကန့်သတ်မထား။ Organization account အတွက် organization evidence / D-U-N-S / website လိုနိုင်သည်။ Account type မရွေးမီ legal owner ကိုဆုံးဖြတ်ရန်။
- Android developer verification ကို 2027 တွင် globally တိုးချဲ့မည့်အကြောင်း Google က ကြေညာထားသည်။ Myanmar အတွက် စတင်သက်ရောက်မည့်နေ့ကို live official help page မှ ပြန်စစ်ပြီးမှ public roll-out လုပ်ရန်။
- APK တိုင်းကို တူညီသော release signing key ဖြင့် sign လုပ်ရမည်။ Key ပျောက်လျှင် in-place update မရနိုင်သောကြောင့် encrypted secret storage + offline recovery copy မရှိမဖြစ်။
- Official domain download page တစ်ခု၊ QR code၊ version, build date, changelog, SHA-256 checksum, signer certificate fingerprint, minimum Android version, install/update guide ပြရန်။
- Auto-update ကို side-load APK အတွက် လုံခြုံစွာ တည်ဆောက်ပြီးမှ ဖွင့်ရန်။ First release မတိုင်မီ package ID, signing key and update path ကို lock လုပ်ရန်။

### Google Play distribution
- New apps should use Android App Bundle (AAB) and Play App Signing; keep upload key protected and Google-managed app signing configured.
- Target API level must be within one year of the latest major Android release; API 37 is the current target for Android 17-era release planning.
- App listing: title, Burmese/English short/long description, icon, phone/tablet screenshots, privacy policy, support email/site, content rating, app access and demo account.
- Complete Data Safety disclosure. If accounts can be created in-app, Google Play requires both an in-app account/data deletion route and a web deletion request route.
- If Play developer account is a personal account created after 2023-11-13, Google currently requires a closed test with at least 12 testers opted in continuously for 14 days before applying for production access. Confirm account type and Play Console dashboard.
- Play account registration fee is currently $25 one-time. Payment method availability varies by location.

## 4. Windows Distribution
- Preferred when mature: Microsoft Store MSIX. Microsoft says MSIX packages are re-signed by the Store and get Store-managed update delivery.
- Direct MSIX download needs a trusted code-signing certificate and .appinstaller update configuration.
- MSI/EXE direct distribution requires publisher code-signing and the publisher owns update delivery.
- Do not use unsigned installers as the long-term commercial distribution method.

## 5. Product Sales and Customer Onboarding

### Product offer
- One product: AK Sale Professional (no Basic/Pro split).
- Planned price from product requirements: 30,000 MMK per month.
- Planned trial: 5 days, created/managed by platform owner.
- No in-app KPay/WavePay checkout or payment-proof upload UI. Record payment and renewal outside the APK through owner administration.
- Display clear plan start, expiry date, support method and renewal terms to the shop owner.

### Sales funnel
1. Lead: hardware/electrical shop list, town/ward, contact permission, expected devices and printer.
2. Demo: show sale, stock, customer debt, purchase, reports and printed Burmese receipt using a real shop example.
3. Trial: create one shop workspace with defined trial start/end; explain limits and data handling.
4. Setup: verify owner access, import opening products, validate row count/stock/price totals, set logo/receipt, pair printer.
5. Staff: issue least-privilege invitations; test permissions from staff device.
6. First-day sign-off: record test sale, return, payment, cash close, export and restore procedure.
7. Follow-up: check sync health, printer stability, catalog accuracy and staff adoption.
8. Paid activation/renewal: owner records the approved payment externally and extends license; app shows updated expiry.
9. Support: ticket/report number, app version, device model, last successful sync and masked logs; never collect passwords or customer secrets.

### Before selling, prepare
- [ ] 60–90 second Burmese demo video, screenshots for phone and computer.
- [ ] One-page feature/pricing sheet and trial/renewal conditions.
- [ ] Burmese install/update guide with safe Android APK install instructions.
- [ ] Shop onboarding form and product import Excel/CSV template.
- [ ] Supported phone / Android version / RAM / storage list.
- [ ] Supported printer table: model, 58/80mm, Bluetooth/Wi-Fi/USB, cutter, Myanmar font raster test.
- [ ] Support channel, contact hours, escalation and refund/cancellation policy.
- [ ] Privacy policy, Terms of Service, data retention and deletion request process.
- [ ] Version changelog, known issues page, maintenance announcement channel.
- [ ] Incident response: suspected account takeover, lost phone, data leak, failed sync, bad release rollback.
- [ ] Backup policy, recovery test and customer data export process.
- [ ] Release owner approval and 2-device final smoke test.

## 6. Legal / Business Readiness in Myanmar

- Ministry of Commerce Notification No. 51/2023 defines Online Sales Business broadly as provision of services by sale of goods or services through an online system. AK Sale subscriptions, online ordering or online promotion may need review under this order. Confirm applicability and registration requirements with Department of Trade / eComReg or a qualified local adviser before broad online sales; do not assume a software subscription is automatically exempt.
- Decide whether sales are under an individual business or registered company. MyCO lists online Form A-1 private company incorporation fee as MMK 300,000 on the official fee page as of this research; other legal, tax and annual-return duties may apply.
- Prepare sales records, invoices/receipts, refund terms, customer support contact and tax records appropriate to the actual business structure.
- Use the actual AK company legal identity only when established; do not imply registration, certification or tax status that has not been completed.

## 7. Free Cloud Capacity and Cost Control

Current Firestore free quota: one free database per project, 1 GiB stored data, 50,000 reads/day, 20,000 writes/day, 20,000 deletes/day and 10 GiB outbound transfer/month. Backup, restore, PITR and TTL are not included in the free quota and require billing. This is shared project quota, not a per-shop allowance.

- Avoid realtime listeners on screens that are not visible.
- Cache product/catalog data locally; pull only delta revisions.
- Batch writes carefully and avoid a document per keystroke.
- Monitor daily reads/writes/storage/outbound and show owner warning before quota exhaustion.
- Keep encrypted customer-controlled local exports; do not pretend Firebase managed backups exist on the free tier.
- Before increasing shops/devices or media uploads, perform a real usage test and calculate costs. Do not enable Blaze, paid storage or paid functions without explicit approval.

## 8. Release Artifact and Update Rules

Each approved release must have:
- [ ] Signed APK for direct install and AAB for Play.
- [ ] Stable package ID and app signing certificate.
- [ ] Increasing versionCode and semantic versionName.
- [ ] SHA-256 file checksum and signer fingerprint published.
- [ ] Release notes: features, fixes, database migration, known issues.
- [ ] Database migration tested from every supported prior version.
- [ ] Backup verified before destructive migration.
- [ ] Staged rollout: internal devices → 3 pilot shops → 10 shops → 25 → 50.
- [ ] Crash/error rate, failed sync and support tickets reviewed at each stage.
- [ ] Previous signed release retained for rollback; user data migration backward compatibility considered.
- [ ] Download page points only to approved signed release, never debug APK or temporary CI artifact.

## 9. Go / No-Go Criteria

GO only if all are true:
1. All critical flows pass automated and real-device tests.
2. No unresolved critical/high security issue or cross-shop data leak.
3. No silent data loss under offline/restart/retry.
4. Accounting and stock reconcile.
5. Tested printer models produce correct Myanmar receipts.
6. Signed update installs over previous version without uninstall/data loss.
7. Legal/privacy/support and distribution requirements are complete.
8. Three pilot shops use it through daily close successfully; issues fixed before expansion.
9. Owner can create, suspend, renew, revoke and audit a shop without developer intervention.
10. Rollback and data export/restore drill passes.

Do not sell the Native Preview as AK Sale Professional yet. The preview is proof of build and initial local catalog only, not a sale-ready release.


## 10. Official reference links checked (2026-12-22)

- Android developer verification and 2027 global rollout: https://developer.android.com/developer-verification
- Android Developer Console account / Full and Limited Distribution: https://support.google.com/android-developer-console/answer/16604405
- Full vs Limited distribution selection: https://support.google.com/android-developer-console/answer/16640817
- Google Play target API policy: https://support.google.com/googleplay/android-developer/answer/16561298
- Play App Signing / AAB: https://support.google.com/googleplay/android-developer/answer/9842756
- Personal account testing requirement: https://support.google.com/googleplay/android-developer/answer/14151465
- Play account deletion requirement: https://support.google.com/googleplay/android-developer/answer/13327111
- Firebase App Distribution invite links: https://firebase.google.com/docs/app-distribution/create-invite-links
- Firebase App Distribution Android release distribution: https://firebase.google.com/docs/app-distribution/android/distribute-console
- Firestore free quotas and billing-only features: https://firebase.google.com/docs/firestore/quotas
- Microsoft Store vs direct Windows app distribution: https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/choose-distribution-path
- Myanmar eComReg: https://www.ecomreg.gov.mm/
- Ministry of Commerce Notification No. 51/2023 source: https://commerce.gov.mm/sites/default/files/documents/2024/05/51-2023%28Online%20Sale%29%20English%20version.pdf
- MyCO registration forms and fee schedule: https://www.myco.dica.gov.mm/public/prescribedforms.aspx
