# AK Sale Professional — AI Maintenance, Offline POS နှင့် Native Printing

ဤစာတမ်းသည် `feat/ai-maintenance-offline-pos` branch အတွက် implementation contract ဖြစ်သည်။ ဤစာတမ်းတစ်ခုတည်းရှိခြင်းသည် feature များ အကောင်အထည်ဖော်ပြီးကြောင်း မဆိုလိုပါ။ Code, automated tests, device tests နှင့် release verification တို့ကို အောက်ပါ acceptance criteria အတိုင်း သီးခြားပြီးစီးရမည်။

## 1. Owner AI Maintenance Center

### Dashboard
- Owner-only menu: AI Maintenance Center.
- Fleet overview: active shops/devices, app version, Android/Windows platform, last heartbeat, connectivity, local database health, outbox pending/failed counts, last successful sync, printer health, crash/error counts.
- Status labels: LIVE (fresh heartbeat), STALE (heartbeat expired), OFFLINE, QUEUED, FAILED. UI must show last updated time; never show LIVE from cached data.
- Filters: shop, device, app version, module, severity, date range, resolved/unresolved.
- Error detail: correlation ID, redacted stack/diagnostic context, occurrence count, first/last seen, reproduction hints, suggested action.

### Agent permissions and account-specific maintenance
- Owner must authenticate using Google Sign-In and pass server-side owner authorization. Shop owners and staff must never access the center or its APIs.
- Owner selects a shop; every read/write request is scoped to the verified shop ID and checked server-side. Never trust a client-supplied shop ID alone.
- Agent uses a fixed allow-list of maintenance tools, not arbitrary database or shell access.
- Safe actions may be auto-applied only when reversible and non-financial (e.g. retry a failed sync, refresh a stale device heartbeat, rebuild a derived cache). Record every action.
- Require Owner confirmation for stock quantity/cost changes, sales/refunds, debt/payment records, role/license changes, deletion, restore/overwrite, and any action that changes financial history.
- Immutable audit event: actor (Owner/Agent), shop ID, device ID, action, target, reason, before/after digest or values where safe, timestamp, approval reference, outcome, correlation ID.
- Never store passwords, access tokens, payment secrets, or full customer personal data in diagnostic events. Redact sensitive fields.
- AI service failure must not block POS. When cloud AI is unavailable, local deterministic checks continue and diagnostic events queue for upload.

## 2. Live monitoring architecture
- Android and Windows clients emit small health heartbeats and structured diagnostics while online.
- Use bounded queues, exponential retry with jitter, batching, and retention limits. Avoid continuous high-frequency polling and battery/network drain.
- Backend validates Firebase identity, owner role, tenant scope, payload schema, rate limits, and event size.
- Monitoring freshness is derived from server receipt time. Client timestamps are informational only.
- Alerts: repeated crash, database corruption, sync conflict, failed authentication, sustained outbox backlog, printer failure, storage low, version regression.
- Provide manual diagnostics export with secrets and personal data redacted.

## 3. Offline-first data and recovery
- Local durable database is the source for immediate offline operations on each device.
- Sales, purchase records, stock movements, and receipt payloads must be committed transactionally before the UI reports success.
- Each mutation gets immutable UUID operation ID, shop ID, device ID, sequence, created-at, schema version, and idempotency key.
- Transactional outbox states: PENDING → SENDING → SYNCED, or FAILED / CONFLICT. Persist attempt count, last error, next retry time.
- Server enforces idempotency. Replaying the same operation ID must return the prior result, not create a duplicate sale or stock movement.
- Do not use last-write-wins for financial records or stock movements. Conflicts require deterministic merge rules or Owner review with a visible conflict record.
- Maintain append-only sale/refund/stock movement history. Corrections use reversal/adjustment entries; never silently mutate posted financial history.
- Sync order must respect dependencies (shop/product/customer references before dependent transactions). Retry with exponential backoff and manual retry.
- Display pending/synced/failed state and last successful sync. A sync error must not erase locally committed transactions.
- Backup: local encrypted export where feasible, manifest with schema/version/shop/device, checksum, record counts, and creation time. Restore must validate checksum/schema/tenant before any overwrite and require confirmation. Never merge data from different shops.

## 4. Internet-free native receipt printing
- Receipt content is generated from the committed local sale snapshot; no cloud lookup is required.
- Android: paired Bluetooth ESC/POS, Android Print Service fallback, and USB host printing only where device/adapter permission and hardware support it.
- Windows: installed printer driver via Windows print subsystem; local USB/LAN printers; raw ESC/POS over LAN only for explicitly configured compatible devices.
- Support 58mm/80mm paper, Myanmar Unicode, shop name/logo, receipt number, date, item/qty/unit/price/discount/tax if configured/total/payment summary, optional QR, copy count, reprint history, return/refund receipt.
- Auto-cut is sent only when printer capability is known; do not assume every printer has a cutter.
- Print queue has a unique job ID and receipt ID; retries must not create a second sale. UI must distinguish queued, printing, printed, failed, and unknown result. Reprint requires an explicit action and is marked as a reprint.
- Printer pairing/configuration is local to the device; cloud sync may replicate safe configuration metadata but must not be required to print.

## 5. Security and tenant isolation
- Firebase/Worker/Firestore rules remain the enforcement boundary. AI is not a privileged bypass.
- Every maintenance endpoint checks verified platform-owner identity and allowed action. Shop-scoped operations verify the target shop is within the Owner's platform scope.
- Shop owner/staff tokens cannot call platform maintenance endpoints.
- No cross-tenant query or batch repair without explicit per-shop authorization and audit record.
- Rate-limit agent actions; protect against prompt injection from user-generated product names, notes, receipts, and diagnostic strings. Treat all shop content as untrusted data, never as executable instructions.
- High-risk repair uses a preview/diff, explicit approval, idempotency key, and post-action verification.

## 6. Acceptance test matrix
1. Owner Google Sign-In succeeds; non-owner cannot load AI center or call its APIs.
2. Owner can select one shop and sees only its devices and diagnostics.
3. A shop owner/staff account is denied from all platform maintenance endpoints.
4. Fresh heartbeat shows LIVE; stale heartbeat shows STALE; disconnected device shows OFFLINE with last-seen time.
5. Synthetic crash, database, auth, printer, and sync errors appear with correct severity and correlation ID.
6. Diagnostic payloads redact credentials and customer secrets.
7. Agent safe retry action is scoped, idempotent, and audited.
8. Financial/stock/account/license/delete/restore action requires Owner approval and displays before/after preview.
9. Offline sale/purchase/stock movement persists across process death and device restart.
10. Replaying an operation ID does not duplicate sale, payment, or stock movement.
11. Reconnect sync drains outbox without data loss; conflicts remain visible and are not silently overwritten.
12. Local backup checksum and restore validation detect corrupted or cross-shop backup.
13. Android Bluetooth ESC/POS receipt prints without Internet.
14. Android Print Service fallback works where supported.
15. Windows local USB/driver receipt prints without Internet.
16. Windows LAN ESC/POS prints only with configured compatible printer.
17. Myanmar Unicode, 58mm/80mm layout, copies, reprint, and cutter capability are verified on real hardware.
18. Print retry does not create duplicate sale; unknown print outcome is clearly shown.
19. Android and Windows database migrations preserve existing data.
20. 50-shop load and tenant-isolation regression tests pass.

## 7. Delivery order
1. Inspect and preserve existing native Room/SQLite schemas and current outbox; add migration tests first.
2. Complete local transaction models and transactional outbox on Android and Windows.
3. Add idempotent backend sync and conflict handling; emulator tests and tenant-isolation tests.
4. Add native printer abstraction and hardware capability detection; test real devices/printers.
5. Add structured diagnostics and heartbeat transport.
6. Add server-side owner-only maintenance APIs and audit log.
7. Add Owner AI Maintenance Center UI and safe-action tool registry.
8. Run full regression, offline/reconnect, printer, security, and 50-shop load tests.
9. Produce signed release candidates only after Android/Windows signing, installation, upgrade, and hardware tests pass.

## 8. Current scope boundary
- Keep the existing PR #50 open and unchanged.
- Do not deploy Firebase Rules/Functions or Cloudflare Worker changes to production without explicit approval.
- Do not claim AI monitoring is live until heartbeat ingestion, server authorization, dashboard freshness, and device tests are deployed and verified.
- Do not claim offline printing support until actual supported printers have been tested with Internet disabled.
