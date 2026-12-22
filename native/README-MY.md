# AK Sale Native App Roadmap (မြန်မာ)

## လက်ရှိအခြေအနေ

`native/android-app` သည် သီးခြား Android Native (Kotlin + Jetpack Compose) စမ်းသပ်တည်ဆောက်မှုဖြစ်သည်။ `v2/index.html` / Capacitor APK 2.1.317 ကို အစားမထိုးသေးပါ။ လက်ရှိ APK ၏ Login နှင့် POS ကို မပြောင်းဘဲ Native app ကို သီးခြားတည်ဆောက်စမ်းသပ်မည်။

ပထမဆုံး Native preview တွင် -
- Room / SQLite local database
- Product add / edit / archive / restore CRUD
- Product name, SKU, barcode, category ဖြင့် Room Flow search
- Shop-scoped SKU uniqueness နှင့် barcode index
- Search result အများဆုံး 200 ခု ပြခြင်း
- MMK ကို integer Long၊ quantity ကို 1/1000 unit integer အဖြစ်သိမ်းခြင်း
- Preview database v1 → v2 data migration (old rows kept and converted)
- Internet မရှိချိန် local catalog အသုံးပြုနိုင်ခြင်း

Native catalog preview ကို local-only `LOCAL_PREVIEW_ONLY` shop ID ဖြင့်သာ သီးခြားထားသည်။ ၎င်းသည် production shop account မဟုတ်၊ Cloud သို့ upload မလုပ်ပါ။

Architecture decisions နှင့် Build Gates ကို `native/ARCHITECTURE-MY.md` တွင် မှတ်တမ်းတင်ထားသည်။

## မပြီးသေးသောအရာများ

ဤ preview ကို production POS သို့မဟုတ် ဆိုင် 50 အတွက် ဖြန့်ချိနိုင်သော APK ဟု မသတ်မှတ်ရ။ အောက်ပါအရာများ မပါသေးပါ -
- လက်ရှိ AK Sale Google / shop / staff login နှင့် role permission ချိတ်ဆက်မှု
- Firebase ID token ဖြင့် Cloud Sync၊ tenant isolation နှင့် conflict resolution
- လက်ရှိ Firestore product data ကို အန္တရာယ်မရှိဘဲ migrate/import လုပ်ခြင်း
- အရောင်း၊ အဝယ်၊ Stock Ledger၊ အကြွေး၊ စာရင်းစစ်နှင့် ဘောင်ချာ
- Bluetooth / Wi-Fi / USB ESC-POS printer integration
- Camera barcode scanning
- Product photo object storage migration
- Windows Native app

## တည်ဆောက်မှုစည်းမျဉ်း

1. လက်ရှိ `2.1.317` production code ကို Native preview အတွက် မဖျက်၊ မပြောင်း။
2. Authentication ကို မိတ္တူအသစ်တီထွင်မည့်အစား လက်ရှိ Firebase Auth identity, shop membership နှင့် license rules ကို စစ်ဆေးပြီးမှ ချိတ်ဆက်။
3. Local SQLite သည် offline-first source of pending changes ဖြစ်မည်။ Sync သည် idempotent operation ID, server timestamp, tenant/shop ID နှင့် conflict policy ပါရမည်။
4. Product, sale, purchase, stock movement တို့ကို transaction များဖြင့် သိမ်းပြီး stock balance ကို ledger နှင့် reconcile လုပ်နိုင်ရမည်။
5. Firestore/R2/Worker binding မတပ်ဆင်ရသေးဘဲ cloud photo upload သို့မဟုတ် production endpoint ဖွင့်မထားရ။
6. Android build, unit tests, emulator tests နှင့် physical printer/device tests အောင်မြင်မှသာ release candidate သတ်မှတ်။
7. Windows Native client ကို .NET 8/WinUI 3 သီးခြား project အဖြစ် တည်ဆောက်ပြီး backend contract တူညီစေရမည်။

## အဆင့်လိုက် ဆောင်ရွက်ရန်

- A: Native Android build reproducible ဖြစ်စေပြီး local database tests ထည့်ရန်။
- B: Existing Firebase login/token ကို သီးခြား adapter ဖြင့် ချိတ်ပြီး shop/user permission စစ်ရန်။
- C: Product data import/export နှင့် offline sync protocol ကို emulator tests ဖြင့် စစ်ရန်။
- D: Sales/purchases/stock/receipt transaction modules တည်ဆောက်ရန်။
- E: Printer and barcode hardware integration tests.
- F: Windows Native client, shared API contract, 50-shop beta rollout and monitoring.