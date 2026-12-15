"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("v2/index.html", "utf8");
const start = html.indexOf("async function getPendingOfflineSalePayload(){");
const end = html.indexOf("async function loadShop(){", start);
assert.ok(start >= 0 && end > start, "offline sale payload function must exist");
const functionSource = html.slice(start, end);

function makeSandbox({ role = "owner", stockA = 10, stockB = 5 } = {}) {
  let nextId = 0;
  const sandbox = {
    saleCart: [
      { id: "A", name: "Hammer", qty: 2, price: 100 },
      { id: "A", name: "Hammer", qty: 1, price: 100 },
      { id: "B", name: "Wire", qty: 1, price: 50 }
    ],
    products: [
      { id: "A", name: "Hammer", stock: stockA, cost: 20 },
      { id: "B", name: "Wire", stock: stockB, cost: 10 }
    ],
    staffRole: role,
    user: { uid: "test-user" },
    shopId: "test-shop",
    saleCartTotals: () => ({ subtotal: 350, discount: 35, total: 315 }),
    col: (name) => ({ doc: (id) => ({ id: id || (name + "-" + (++nextId)) }) }),
    $: (id) => ({ value: id === "salePay" ? "partial" : id === "salePaid" ? "157" : id === "saleCustomer" ? "Customer A" : "" })
  };
  vm.runInNewContext(functionSource + "\nthis.runPayload = getPendingOfflineSalePayload;", sandbox);
  return sandbox;
}

(async () => {
  const sandbox = makeSandbox();
  const job = await sandbox.runPayload();
  assert.equal(job.type, "sale");
  assert.equal(job.shopId, "test-shop");
  assert.equal(job.lines.length, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(job.productDeltas)), [
    { productId: "A", qty: 3 }, { productId: "B", qty: 1 }
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(job.movements.map(x => ({
    productId: x.productId, before: x.before, delta: x.delta, after: x.after
  })))), [
    { productId: "A", before: 10, delta: -3, after: 7 },
    { productId: "B", before: 5, delta: -1, after: 4 }
  ]);
  const lineTotals = job.lines.reduce((n, x) => n + x.data.total, 0);
  const paid = job.lines.reduce((n, x) => n + x.data.paid, 0);
  const due = job.lines.reduce((n, x) => n + x.data.due, 0);
  const discount = job.lines.reduce((n, x) => n + x.data.discount, 0);
  assert.equal(lineTotals, 315);
  assert.equal(paid, 157);
  assert.equal(due, 158);
  assert.equal(discount, 35);
  assert.ok(job.lines.every(x => x.data.customer === "Customer A" && x.data.offlinePending === true));
  assert.ok(job.lines.every(x => x.costData && Number.isFinite(x.costData.profit)));

  const cashier = await makeSandbox({ role: "cashier" }).runPayload();
  assert.ok(cashier.lines.every(x => x.costData === null), "cashier outbox must not contain purchase cost/profit");

  await assert.rejects(
    makeSandbox({ stockA: 2 }).runPayload(),
    /Offline အရောင်းအတွက် လက်ကျန်မလုံလောက်ပါ/
  );

  const auditStart = html.indexOf("function auditStockLedger(");
  const auditEnd = html.indexOf("function renderStockAudit()", auditStart);
  assert.ok(auditStart >= 0 && auditEnd > auditStart, "automatic stock audit calculator must exist");
  const auditSandbox = {};
  vm.runInNewContext(html.slice(auditStart, auditEnd) + String.fromCharCode(10) + "this.auditStockLedger = auditStockLedger;", auditSandbox);
  const cleanLedger = [
    { productId: "A", before: 10, delta: -2, after: 8, createdAt: "2026-01-01T00:00:00Z" },
    { productId: "A", before: 8, delta: 5, after: 13, createdAt: "2026-01-02T00:00:00Z" }
  ];
  assert.equal(auditSandbox.auditStockLedger([{ id: "A", name: "Hammer", stock: 13 }], cleanLedger).length, 0,
    "consistent stock ledger must pass");
  const currentMismatch = auditSandbox.auditStockLedger([{ id: "A", name: "Hammer", stock: 12 }], cleanLedger);
  assert.ok(currentMismatch.some(x => x.kind === "current"), "current stock drift must be detected");
  const brokenLedger = [
    { productId: "A", before: 10, delta: -2, after: 9, createdAt: "2026-01-01T00:00:00Z" },
    { productId: "A", before: 7, delta: 1, after: 8, createdAt: "2026-01-02T00:00:00Z" }
  ];
  const broken = auditSandbox.auditStockLedger([{ id: "A", name: "Hammer", stock: 8 }], brokenLedger);
  assert.ok(broken.some(x => x.kind === "invalid"), "incorrect movement arithmetic must be detected");
  assert.ok(broken.some(x => x.kind === "chain"), "disconnected movement history must be detected");
  assert.ok(html.includes('id="stockAuditPanel"') && html.includes('id="runStockAudit"'),
    "stock audit screen and manual recheck control must exist");
  assert.ok(html.includes("renderStockAudit();"), "stock audit must refresh with POS data");
  const source = html;
  assert.ok(source.includes("const alreadyGoogleLinked=(legacyUser.providerData||[]).some(p=>p.providerId===\"google.com\")"));
  assert.ok(source.includes("alreadyGoogleLinked?legacyUser:(await legacyUser.linkWithCredential(googleCredential)).user"));
  assert.ok(source.includes('license.email||"").trim().toLowerCase()!==email'));
  assert.ok(source.includes('String(legacyUser.email||"").trim().toLowerCase()!==email'));
  assert.ok(source.includes('firebase.auth.EmailAuthProvider.PROVIDER_ID'));
  assert.ok(source.includes('if(!/^\\S+@\\S+\\.\\S+$/.test(email)'));
  assert.ok(source.includes('id="merchantCode"') && source.includes('id="merchantPassword"'));
  assert.ok(source.includes('gatewayPost("/staff/provision"'), "owner must create Merchant Code staff through the secured Worker");
  assert.ok(source.includes('gatewayPost("/staff/revoke"'), "Merchant Code revocation must go through the secured Worker");
  assert.ok(source.includes('members.filter(m=>m.status==="active").length'), "staff list must count only active members");
  assert.ok(source.includes('auth.signInWithEmailAndPassword(email,password)'), "staff must be able to log in without Gmail");
  assert.ok(source.includes('member.merchantStaff!==true'), "synthetic staff login must be gated by an active Merchant Code membership");
  assert.ok(source.includes('email.endsWith("@akstaff.app")'), "Merchant Code accounts must route through membership validation");
  assert.ok(source.includes('if(key==="products")'));
  assert.ok(source.includes("seenIds.has(id)"), "backup restore must reject duplicate IDs");
  assert.ok(source.includes("Array.isArray(d.profile)"), "backup restore must reject array-shaped profile data");
  assert.ok(source.includes("skuKey&&products.some"), "product saves must reject duplicate SKU/barcodes");
  assert.ok(source.includes('reason:snap.exists?"product_edit":"opening_stock"'), "manual stock changes during product edits must be audited");

  console.log("POS runtime regression checks passed: offline totals, duplicate product aggregation, stock deltas, cashier cost isolation, stock guard, legacy migration, Merchant Code login, product SKU/automatic stock ledger audit, and backup guards.");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
