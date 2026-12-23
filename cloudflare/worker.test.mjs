import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";

const source = await readFile(new URL("./worker.js", import.meta.url), "utf8");
const { default: worker, firestoreBeginTransaction, firestoreReadInTransaction, firestoreCommitTransaction, firestoreRollbackTransaction } = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));

function testIdToken(provider = "google.com") {
  const payload = Buffer.from(JSON.stringify({ firebase: { sign_in_provider: provider } })).toString("base64url");
  return "header." + payload + ".signature";
}


test("uses Firebase ID token for Spark Firestore transaction begin, read and commit", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const idToken = "firebase-user-id-token";
  const transaction = "opaque-transaction-token";
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith(":beginTransaction")) {
      return new Response(JSON.stringify({ transaction }), { status: 200 });
    }
    if (String(url).includes("/shops/shop-a/pos/products/records/p1?transaction=")) {
      return new Response(JSON.stringify({ name: "p1", fields: { stock: { integerValue: "5" } } }), { status: 200 });
    }
    if (String(url).endsWith(":commit")) {
      return new Response(JSON.stringify({ writeResults: [{}] }), { status: 200 });
    }
    throw new Error("Unexpected Firestore request: " + url);
  };
  try {
    const tx = await firestoreBeginTransaction(idToken);
    assert.equal(tx, transaction);
    const read = await firestoreReadInTransaction(
      "shops/shop-a/pos/products/records/p1", idToken, tx
    );
    assert.equal(read.exists, true);
    assert.equal(read.data.fields.stock.integerValue, "5");
    const writes = [{
      update: {
        name: "projects/ak-onlin-sales/databases/(default)/documents/shops/shop-a/pos/products/records/p1",
        fields: { stock: { integerValue: "4" } }
      }
    }];
    const committed = await firestoreCommitTransaction(idToken, tx, writes);
    assert.equal(committed.writeResults.length, 1);
    assert.equal(calls.length, 3);
    for (const call of calls) {
      assert.equal(new Headers(call.options.headers).get("Authorization"), "Bearer " + idToken);
    }
    assert.deepEqual(JSON.parse(calls[0].options.body), { options: { readWrite: {} } });
    assert.equal(new URL(calls[1].url).searchParams.get("transaction"), transaction);
    assert.deepEqual(JSON.parse(calls[2].options.body), { transaction, writes });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("does not expose Firestore transaction reads to anonymous or malformed callers", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("No request expected"); };
  try {
    await assert.rejects(() => firestoreBeginTransaction(""), /valid Firebase ID token/);
    await assert.rejects(() => firestoreReadInTransaction("../licenses/shop-a", "valid-token", "tx"), /path or transaction ID/);
    await assert.rejects(() => firestoreCommitTransaction("valid-token", "tx", []), /commit payload/);
    await firestoreRollbackTransaction("valid-token", "");
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("treats a missing transaction document as a normal not-found result", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { status: "NOT_FOUND" } }), { status: 404 });
  try {
    const result = await firestoreReadInTransaction("shops/shop-a/pos/products/records/missing", "valid-token", "tx");
    assert.equal(result.exists, false);
    assert.equal(result.status, 404);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("disables legacy password-based shop-owner provisioning", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("Firebase must not be called"); };
  try {
    const response = await worker.fetch(new Request("https://ak-sale-backend.painglin102.workers.dev/owner/provision", {
      method: "POST",
      headers: { "Origin": "https://rmaynah102-afk.github.io", "Content-Type": "application/json" },
      body: JSON.stringify({ email: "shop@example.com", password: "password123", apiKey: "test" })
    }), {});
    assert.equal(response.status, 410);
    assert.equal((await response.json()).error, "google_owner_invitation_required");
    assert.equal(calls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("rejects email-password shop-owner identity for every owner-only Worker action", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("accounts:lookup")) {
      return new Response(JSON.stringify({ users: [{
        email: "shop@example.com", localId: "shop-owner-uid", emailVerified: true
      }] }), { status: 200 });
    }
    throw new Error("Worker must reject a password shop owner before Firestore access.");
  };
  try {
    const response = await worker.fetch(staffRequest("/staff/provision", {
      apiKey: "test-api-key", name: "Cashier One", role: "cashier", password: "strong-pass-123"
    }, "Bearer " + testIdToken("password")), {});
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, "verified_shop_owner_required");
    assert.equal(calls.length, 1);
  } finally { globalThis.fetch = originalFetch; }
});

function staffRequest(path, body, authorization = "Bearer " + testIdToken()) {
  return new Request("https://ak-sale-backend.painglin102.workers.dev"+path, {
    method:"POST",
    headers:{
      "Origin":"https://rmaynah102-afk.github.io",
      "Authorization":authorization,
      "Content-Type":"application/json"
    },
    body:JSON.stringify(body)
  });
}

test("forwards approved Google owner-invitation verification to the Firebase callable", async () => {
  const originalFetch=globalThis.fetch;
  let forwarded;
  globalThis.fetch=async(url,options={})=>{
    forwarded={url:String(url),options};
    return new Response(JSON.stringify({result:{
      ok:true,status:"active",shopId:"new-shop-uid",role:"owner"
    }}),{status:200,headers:{"Content-Type":"application/json"}});
  };
  try {
    const response=await worker.fetch(staffRequest("/call/claimOwnerProvisioning",{
      data:{}
    },"Bearer "+testIdToken("google.com")),{});
    const body=await response.json();
    assert.equal(response.status,200);
    assert.equal(body.result.ok,true);
    assert.equal(body.result.shopId,"new-shop-uid");
    assert.equal(forwarded.url,"https://us-central1-ak-onlin-sales.cloudfunctions.net/claimOwnerProvisioning");
    assert.equal(new Headers(forwarded.options.headers).get("Authorization"),"Bearer "+testIdToken("google.com"));
    const forwardedBody = typeof forwarded.options.body === "string"
      ? forwarded.options.body
      : new TextDecoder().decode(forwarded.options.body);
    assert.deepEqual(JSON.parse(forwardedBody),{data:{}});
  } finally {globalThis.fetch=originalFetch}
});

test("verifies Merchant Code and active membership/license in one client request", async () => {
  const originalFetch=globalThis.fetch;
  const calls=[];
  const code="A1B2C3D4E5F6";
  const email="staff."+code.toLowerCase()+"@akstaff.app";
  const hash=createHash("sha256").update(code).digest("hex");
  globalThis.fetch=async(url,options={})=>{
    const u=String(url);calls.push({url:u,options});
    if(u.includes("accounts:lookup")) {
      const body=JSON.parse(options.body);
      assert.ok(body.idToken);
      return new Response(JSON.stringify({users:[{localId:"merchant-staff-uid",email,emailVerified:true}]}),{status:200});
    }
    if(u.includes("/documents/shopMembers/merchant-staff-uid")) {
      return new Response(JSON.stringify({fields:{
        shopId:{stringValue:"shop-verified-uid"},
        role:{stringValue:"cashier"},
        status:{stringValue:"active"},
        email:{stringValue:email},
        merchantStaff:{booleanValue:true},
        merchantCodeHash:{stringValue:hash},
        name:{stringValue:"Cashier One"},
        canPrint:{booleanValue:true}
      }}),{status:200});
    }
    if(u.includes("/documents/licenses/shop-verified-uid")) {
      return new Response(JSON.stringify({fields:{
        status:{stringValue:"active"},
        expiresAt:{timestampValue:"2099-01-01T00:00:00.000Z"}
      }}),{status:200});
    }
    throw new Error("Unexpected Firebase request: "+u);
  };
  try {
    const response=await worker.fetch(staffRequest("/staff/verify-login",{
      apiKey:"test-api-key",code
    },"Bearer "+testIdToken("password")),{});
    const body=await response.json();
    assert.equal(response.status,200);
    assert.equal(body.ok,true);
    assert.equal(body.uid,"merchant-staff-uid");
    assert.equal(body.email,email);
    assert.equal(body.shopId,"shop-verified-uid");
    assert.equal(body.role,"cashier");
    assert.equal(body.name,"Cashier One");
    assert.equal(body.canPrint,true);
    assert.equal(calls.length,3);
  } finally {globalThis.fetch=originalFetch}
});

test("rejects invalid Merchant Code or a Google token before querying staff data", async () => {
  const originalFetch=globalThis.fetch;
  let calls=0;
  globalThis.fetch=async()=>{calls++;throw new Error("No Firebase calls expected");};
  try {
    const invalidCode=await worker.fetch(staffRequest("/staff/verify-login",{
      apiKey:"test-api-key",code:"BAD"
    },"Bearer "+testIdToken("password")),{});
    assert.equal(invalidCode.status,400);
    assert.equal((await invalidCode.json()).error,"invalid_merchant_code");

    const googleToken=await worker.fetch(staffRequest("/staff/verify-login",{
      apiKey:"test-api-key",code:"A1B2C3D4E5F6"
    },"Bearer "+testIdToken("google.com")),{});
    assert.equal(googleToken.status,403);
    assert.equal((await googleToken.json()).error,"merchant_password_provider_required");
    assert.equal(calls,0);
  } finally {globalThis.fetch=originalFetch}
});

test("rejects revoked Merchant Code memberships and expired shop licenses", async () => {
  const originalFetch=globalThis.fetch;
  const code="A1B2C3D4E5F6",email="staff."+code.toLowerCase()+"@akstaff.app";
  const hash=createHash("sha256").update(code).digest("hex");
  let status="suspended",expiry="2099-01-01T00:00:00.000Z";
  globalThis.fetch=async(url)=>{
    const u=String(url);
    if(u.includes("accounts:lookup"))return new Response(JSON.stringify({users:[{localId:"merchant-staff-uid",email,emailVerified:true}]}),{status:200});
    if(u.includes("/documents/shopMembers/"))return new Response(JSON.stringify({fields:{
      shopId:{stringValue:"shop-a"},role:{stringValue:"employee"},status:{stringValue:status},
      email:{stringValue:email},merchantStaff:{booleanValue:true},merchantCodeHash:{stringValue:hash}
    }}),{status:200});
    if(u.includes("/documents/licenses/"))return new Response(JSON.stringify({fields:{
      status:{stringValue:"active"},expiresAt:{timestampValue:expiry}
    }}),{status:200});
    throw new Error("Unexpected Firebase request: "+u);
  };
  try {
    let response=await worker.fetch(staffRequest("/staff/verify-login",{apiKey:"test-api-key",code},"Bearer "+testIdToken("password")),{});
    assert.equal(response.status,403);
    assert.equal((await response.json()).error,"merchant_membership_or_permission_invalid");

    status="active";
    expiry="2000-01-01T00:00:00.000Z";
    response=await worker.fetch(staffRequest("/staff/verify-login",{apiKey:"test-api-key",code},"Bearer "+testIdToken("password")),{});
    assert.equal(response.status,403);
    assert.equal((await response.json()).error,"active_shop_license_required");
  } finally {globalThis.fetch=originalFetch}
});

test("provisions a Merchant Code staff account through Firebase Auth REST and atomic Firestore membership", async () => {
  const originalFetch=globalThis.fetch;
  const calls=[];
  globalThis.fetch=async(url,options={})=>{
    const u=String(url);calls.push({url:u,options});
    if(u.includes("accounts:lookup"))return new Response(JSON.stringify({users:[{localId:"shop-owner-uid-123",email:"shop@example.com",emailVerified:true}]}),{status:200});
    if(u.includes("/documents/shopMembers/"))return new Response(JSON.stringify({error:{status:"NOT_FOUND"}}),{status:404});
    if(u.includes("/documents/licenses/"))return new Response(JSON.stringify({fields:{status:{stringValue:"active"},expiresAt:{timestampValue:"2099-01-01T00:00:00.000Z"}}}),{status:200});
    if(u.includes("/documents/shopStaffSlots/"))return new Response(JSON.stringify({error:{status:"NOT_FOUND"}}),{status:404});
    if(u.includes("accounts:signUp"))return new Response(JSON.stringify({localId:"staff-user-uid-123",idToken:"staff-created-id-token"}),{status:200});
    if(u.includes("accounts:update"))return new Response(JSON.stringify({emailVerified:true}),{status:200});
    if(u.includes("documents:commit"))return new Response(JSON.stringify({writeResults:[{},{}]}),{status:200});
    throw new Error("Unexpected Firebase request: "+u);
  };
  try{
    const response=await worker.fetch(staffRequest("/staff/provision",{
      apiKey:"test-api-key",name:"Cashier One",role:"cashier",password:"strong-pass-123"
    }),"Bearer "+testIdToken("google.com"));
    const body=await response.json();
    assert.equal(response.status,200);
    assert.equal(body.ok,true);
    assert.equal(body.uid,"staff-user-uid-123");
    assert.match(body.code,/^[A-F0-9]{12}$/);
    assert.equal(body.slot,1);
    const signUp= calls.find(x=>x.url.includes("accounts:signUp"));
    assert.equal(JSON.parse(signUp.options.body).email,"staff."+body.code.toLowerCase()+"@akstaff.app");
    const update= calls.find(x=>x.url.includes("accounts:update"));
    assert.equal(JSON.parse(update.options.body).emailVerified,true);
    const commit=calls.find(x=>x.url.includes("documents:commit"));
    const writes=JSON.parse(commit.options.body).writes;
    assert.equal(writes.length,2);
    assert.equal(writes[0].update.fields.merchantStaff.booleanValue,true);
    assert.equal(writes[0].update.fields.role.stringValue,"cashier");
    assert.equal(writes[0].update.fields.createdBy.stringValue,"shop-owner-uid-123");
    assert.equal(writes[1].update.fields.uid.stringValue,"staff-user-uid-123");
    assert.equal(writes[1].update.fields.role.stringValue,"cashier");
  }finally{globalThis.fetch=originalFetch}
});

test("refuses Merchant Code staff creation when the shop license is inactive", async () => {
  const originalFetch=globalThis.fetch;
  const calls=[];
  globalThis.fetch=async(url)=>{
    const u=String(url);calls.push(u);
    if(u.includes("accounts:lookup"))return new Response(JSON.stringify({users:[{localId:"shop-owner-uid-123",email:"shop@example.com",emailVerified:true}]}),{status:200});
    if(u.includes("/documents/shopMembers/"))return new Response(JSON.stringify({error:{status:"NOT_FOUND"}}),{status:404});
    if(u.includes("/documents/licenses/"))return new Response(JSON.stringify({fields:{status:{stringValue:"suspended"},expiresAt:{timestampValue:"2099-01-01T00:00:00.000Z"}}}),{status:200});
    throw new Error("No further Firebase call expected");
  };
  try{
    const response=await worker.fetch(staffRequest("/staff/provision",{apiKey:"test-api-key",name:"Cashier",role:"cashier",password:"strong-pass-123"}),{});
    assert.equal(response.status,403);
    assert.equal((await response.json()).error,"active_shop_license_required");
    assert.equal(calls.length,3);
  }finally{globalThis.fetch=originalFetch}
});


test("serves an AK-branded browser download page without exposing GitHub URLs", async () => {
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(url)=>{
    assert.ok(String(url).includes("api.github.com/repos/rmaynah102-afk/Ak-online-sales/releases/latest"));
    return new Response(JSON.stringify({tag_name:"v2.1.317-professional-999",published_at:"2026-12-18T00:00:00Z",assets:[{name:"app-release.apk",size:12345678,url:"https://api.github.com/assets/1",browser_download_url:"https://github.com/example/release.apk"}]}),{status:200});
  };
  try{
    const response=await worker.fetch(new Request("https://ak-sale-backend.painglin102.workers.dev/download"),{});
    const html=await response.text();
    assert.equal(response.status,200);
    assert.match(html,/AK POS &amp; WHOLESALE COMPANY|AK POS & WHOLESALE COMPANY/);
    assert.match(html,/AK Sale Professional/);
    assert.ok(html.includes("Version 2.1.317"));
    assert.ok(html.includes("/download/latest.apk"));
    assert.doesNotMatch(html,/github\\.com/);
  }finally{globalThis.fetch=originalFetch}
});

test("shows the semantic version of a published Native 3.0.0 APK", async () => {
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(url)=>{
    assert.ok(String(url).includes("/releases/latest"));
    return new Response(JSON.stringify({
      tag_name:"v3.0.0-native-1",
      published_at:"2026-12-22T19:00:00Z",
      assets:[{
        name:"AK-Sale-Native-3.0.0.apk",
        size:16777216,
        url:"https://api.github.com/assets/native-1",
        browser_download_url:"https://github.com/example/AK-Sale-Native-3.0.0.apk"
      }]
    }),{status:200});
  };
  try {
    const response=await worker.fetch(new Request("https://ak-sale-backend.painglin102.workers.dev/download"),{});
    const html=await response.text();
    assert.equal(response.status,200);
    assert.ok(html.includes("Version 3.0.0"));
    assert.ok(html.includes("16.0 MB"));
    assert.ok(html.includes("/download/latest.apk"));
  } finally {globalThis.fetch=originalFetch}
});

test("streams the latest public APK through the branded AK download endpoint", async () => {
  const originalFetch=globalThis.fetch;
  const calls=[];
  globalThis.fetch=async(url,options={})=>{
    calls.push(String(url));
    if(String(url).includes("/releases/latest"))return new Response(JSON.stringify({tag_name:"v2.1.317-professional-999",assets:[{name:"app-release.apk",size:5,url:"https://api.github.com/assets/1",browser_download_url:"https://github.com/example/release.apk"}]}),{status:200});
    if(String(url)==="https://github.com/example/release.apk")return new Response(new Uint8Array([1,2,3,4,5]),{status:200,headers:{"Content-Type":"application/octet-stream"}});
    throw new Error("Unexpected request: "+url);
  };
  try{
    const response=await worker.fetch(new Request("https://ak-sale-backend.painglin102.workers.dev/download/latest.apk"),{});
    assert.equal(response.status,200);
    assert.equal(response.headers.get("Content-Type"),"application/vnd.android.package-archive");
    assert.ok(response.headers.get("Content-Disposition").includes("AK-POS-Wholesale-Company-Software.apk"));
    assert.deepEqual(Array.from(new Uint8Array(await response.arrayBuffer())),[1,2,3,4,5]);
    assert.equal(calls.length,2);
  }finally{globalThis.fetch=originalFetch}
});


function firestoreField(value) {
  if (typeof value === "string") return {stringValue:value};
  if (typeof value === "boolean") return {booleanValue:value};
  if (typeof value === "number") return Number.isInteger(value)?{integerValue:String(value)}:{doubleValue:value};
  if (Array.isArray(value)) return {arrayValue:{values:value.map(item=>({mapValue:{fields:Object.fromEntries(Object.entries(item).map(([k,v])=>[k,firestoreField(v)]))}}))}};
  if (value && typeof value === "object") return {mapValue:{fields:Object.fromEntries(Object.entries(value).map(([k,v])=>[k,firestoreField(v)]))}};
  return {nullValue:null};
}
function firestoreFields(value) {
  return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,firestoreField(item)]));
}

test("creates a short-lived public invoice from an authenticated tenant sale without exposing customer phone", async () => {
  const originalFetch=globalThis.fetch,calls=[];
  globalThis.fetch=async(url,options={})=>{
    const u=String(url);calls.push({url:u,options});
    if(u.includes("accounts:lookup"))return new Response(JSON.stringify({users:[{localId:"shop-owner-uid",email:"shop@example.com",emailVerified:true}]}),{status:200});
    if(u.includes("/documents/shopMembers/"))return new Response(JSON.stringify({error:{status:"NOT_FOUND"}}),{status:404});
    if(u.includes("/documents/licenses/"))return new Response(JSON.stringify({fields:{status:{stringValue:"active"},expiresAt:{timestampValue:"2099-01-01T00:00:00.000Z"}}}),{status:200});
    if(u.includes("/pos/sales/records/sale-123"))return new Response(JSON.stringify({fields:firestoreFields({
      items:[{productId:"p1",name:"Wire",qty:2,priceType:"retail",unit:"လိပ်",price:5000,total:10000}],
      subtotal:10000,discount:0,total:10000,paid:10000,due:0,
      customer:"Customer One",customerPhone:"09123456789",cashier:"Cashier",payment:"cash",
      createdAt:"2026-12-19T12:00:00.000Z",refunded:false
    })}),{status:200});
    if(u.includes("/pos/settings/records/shopProfile"))return new Response(JSON.stringify({fields:firestoreFields({shopName:"AK Hardware",address:"Mandalay",phone:"09999999999"})}),{status:200});
    if(u.includes("/documents/publicInvoices?documentId=")) {
      const fields=JSON.parse(options.body).fields;
      assert.equal(fields.shopId.stringValue,"shop-owner-uid");
      assert.equal(fields.saleId.stringValue,"sale-123");
      assert.equal(fields.customer.stringValue,"Customer One");
      assert.equal(fields.items.arrayValue.values[0].mapValue.fields.name.stringValue,"Wire");
      assert.equal(fields.customerPhone,undefined);
      assert.equal(fields.revoked.booleanValue,false);
      assert.ok(Date.parse(fields.expiresAt.timestampValue)>Date.now());
      return new Response(JSON.stringify({name:"created"}),{status:200});
    }
    throw new Error("Unexpected invoice request: "+u);
  };
  try {
    const response=await worker.fetch(staffRequest("/invoice/create",{apiKey:"test-api-key",saleId:"sale-123"},"Bearer "+testIdToken("google.com")),{});
    const body=await response.json();
    assert.equal(response.status,200);
    assert.equal(body.ok,true);
    assert.match(body.url,/^https:\/\/ak-sale-backend\.painglin102\.workers\.dev\/invoice\?token=[a-f0-9]{48}$/);
    assert.ok(calls.some(x=>x.url.includes("/documents/publicInvoices?documentId=")));
  } finally {globalThis.fetch=originalFetch}
});

test("serves an unguessable public invoice through anonymous Firestore get and escapes HTML", async () => {
  const originalFetch=globalThis.fetch,token="ab".repeat(24),hash=createHash("sha256").update(token).digest("hex");
  let readUrl="",readHeaders={};
  globalThis.fetch=async(url,options={})=>{
    readUrl=String(url);readHeaders=options.headers||{};
    return new Response(JSON.stringify({fields:firestoreFields({
      tokenHash:hash,shopId:"shop-owner-uid",saleId:"sale-123",
      shopName:"<AK Hardware>",shopAddress:"Mandalay",shopPhone:"09999999999",
      customer:"<script>alert(1)</script>",cashier:"Cashier",payment:"kpay",
      items:[{name:"Wire & Cable",qty:2,unit:"လိပ်",price:5000,total:10000}],
      subtotal:10000,discount:0,total:10000,paid:5000,due:5000,
      createdAt:"2026-12-19T12:00:00.000Z",expiresAt:"2099-01-01T00:00:00.000Z",revoked:false
    })}),{status:200});
  };
  try {
    const response=await worker.fetch(new Request("https://ak-sale-backend.painglin102.workers.dev/invoice?token="+token),{});
    const html=await response.text();
    assert.equal(response.status,200);
    assert.match(readUrl,new RegExp("/documents/publicInvoices/"+hash+"$"));
    assert.equal(Object.keys(readHeaders).length,0);
    assert.ok(html.includes("&lt;AK Hardware&gt;"));
    assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert.ok(html.includes("Wire &amp; Cable"));
    assert.ok(html.includes("Print / PDF"));
    assert.ok(!html.includes("customerPhone"));
  } finally {globalThis.fetch=originalFetch}
});

test("rejects expired or revoked public invoice tokens", async () => {
  const originalFetch=globalThis.fetch,token="cd".repeat(24),hash=createHash("sha256").update(token).digest("hex");
  globalThis.fetch=async()=>new Response(JSON.stringify({fields:firestoreFields({
    tokenHash:hash,expiresAt:"2020-01-01T00:00:00.000Z",revoked:true
  })}),{status:200});
  try {
    const response=await worker.fetch(new Request("https://ak-sale-backend.painglin102.workers.dev/invoice?token="+token),{});
    assert.equal(response.status,410);
    assert.match(await response.text(),/သက်တမ်းကုန်/);
  } finally {globalThis.fetch=originalFetch}
});


test("serves the separate Company Control Center through Worker static assets", async () => {
  const requestedPaths = [];
  const env = {
    ASSETS: {
      async fetch(request) {
        const path = new URL(request.url).pathname;
        requestedPaths.push(path);
        return new Response(path === "/company/"
          ? '<!doctype html><script src="../firebase-config.js"></script><title>AK Company Control Center</title>'
          : "asset:" + path, {
          status: 200,
          headers: { "Content-Type": path.endsWith(".svg") ? "image/svg+xml" : "text/html; charset=utf-8" }
        });
      }
    }
  };
  const response = await worker.fetch(new Request("https://ak-sale-backend.painglin102.workers.dev/company"), env);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /AK Company Control Center/);
  assert.deepEqual(requestedPaths, ["/company/"]);

  const config = await worker.fetch(new Request("https://ak-sale-backend.painglin102.workers.dev/firebase-config.js"), env);
  assert.equal(config.status, 200);
  const icon = await worker.fetch(new Request("https://ak-sale-backend.painglin102.workers.dev/v2/icon.svg"), env);
  assert.equal(icon.status, 200);
  assert.deepEqual(requestedPaths, ["/company/", "/firebase-config.js", "/v2/icon.svg"]);
});

test("reports a clear setup error if Company Control Center assets are not bound", async () => {
  const response = await worker.fetch(new Request("https://ak-sale-backend.painglin102.workers.dev/company/"), {});
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "company_portal_assets_unavailable");
});
