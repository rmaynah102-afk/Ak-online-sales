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
- DAO/migration/numeric tests PASS; durable outbox save/edit/archive/restore and duplicate-SKU transaction rollback tests PASS in CI run 51019330453.
- Android Debug APK + SHA-256 artifact: CI run 51019330453 (artifact 17529879217; temporary CI artifact, not release installer).
- Latest debounce/source adjustment is under a new CI run; final current-head build confirmation is still required.

Windows Native:
- .NET 10 LTS + WinUI 3 + Windows App SDK 2.7.2 + SQLite.
- Local Product Catalog add/edit/archive/restore, shop-scoped SKU search, MMK/quantity precision.
- Windows SQLite tenant/catalog and transactional Outbox retry tests PASS in CI run 51020702651. Earlier self-contained x64 Preview publish and SHA-256 artifact PASS in run 51019346193 (artifact 17530656375); latest UI/Outbox source re-build is being rechecked.
- Windows Preview သည် unsigned/unpackaged build ဖြစ်ပြီး production installer မဟုတ်ပါ။

Legacy 2.1.317 POS regression, Firestore Rules emulator, Cloudflare Worker provisioning/auth and source checks PASS on the updated PR head in run 51019466319.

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