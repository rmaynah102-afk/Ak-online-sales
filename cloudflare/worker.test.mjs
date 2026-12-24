import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";

const source = await readFile(new URL("./worker.js", import.meta.url), "utf8");
const appHtml = await readFile(new URL("../v2/index.html", import.meta.url), "utf8");
const { default: worker } = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));

test("exposes Online Invoice Link from shared POS sales UI on Android and Windows", () => {
  assert.ok(appHtml.includes('data-online-invoice='));
  assert.ok(appHtml.includes('async function createOnlineInvoiceLink(saleId)'));
  assert.ok(appHtml.includes('GATEWAY+"/invoice/create"'));
  assert.ok(appHtml.includes('Online ဘောင်ချာ Link'));
  assert.ok(appHtml.includes('ak-sale-backend\\.painglin102\\.workers\\.dev\\/invoice\\?token='));
});

function testIdToken(provider = "google.com") {
  const payload = Buffer.from(JSON.stringify({ firebase: { sign_in_provider: provider } })).toString("base64url");
  return "header." + payload + ".signature";
}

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

test("rejects email-password identities from owner-only staff provisioning", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response(JSON.stringify({users:[{email:"shop@example.com",localId:"shop-owner-uid",emailVerified:true}]}),{status:200}); };
  try {
    const response = await worker.fetch(staffRequest("/staff/provision", {
      apiKey:"test-api-key",name:"",role:"cashier"
    }, "Bearer " + testIdToken("password")), {});
    assert.equal(response.status,403);
    assert.equal((await response.json()).error,"verified_shop_owner_required");
    assert.equal(calls,1);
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
      apiKey:"test-api-key",name:"Cashier One",role:"cashier"
    }),"Bearer "+testIdToken("google.com"));
    const body=await response.json();
    assert.equal(response.status,200);
    assert.equal(body.ok,true);
    assert.equal(body.uid,"staff-user-uid-123");
    assert.match(body.code,/^[A-F0-9]{12}$/);
    assert.equal(body.slot,1);
    const signUp= calls.find(x=>x.url.includes("accounts:signUp"));
    assert.equal(JSON.parse(signUp.options.body).email,"staff."+body.code.toLowerCase()+"@akstaff.app");
    assert.equal(JSON.parse(signUp.options.body).password,body.code);
    const update= calls.find(x=>x.url.includes("accounts:update"));
    assert.equal(JSON.parse(update.options.body).emailVerified,true);
    const commit=calls.find(x=>x.url.includes("documents:commit"));
    const writes=JSON.parse(commit.options.body).writes;
    assert.equal(writes.length,2);
    assert.equal(writes[0].update.fields.merchantStaff.booleanValue,true);
    assert.equal(writes[0].update.fields.role.stringValue,"cashier");
    assert.equal(writes[0].update.fields.createdBy.stringValue,"shop-owner-uid-123");
    const staffExpiry=Date.parse(writes[0].update.fields.expiresAt.timestampValue);
    assert.ok(staffExpiry>Date.now()+2.99*24*60*60*1000);
    assert.ok(staffExpiry<=Date.now()+3*24*60*60*1000+5000);
    assert.equal(body.expiresAt,writes[0].update.fields.expiresAt.timestampValue);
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
    const response=await worker.fetch(staffRequest("/staff/provision",{apiKey:"test-api-key",name:"Cashier",role:"cashier"}),{});
    assert.equal(response.status,403);
    assert.equal((await response.json()).error,"active_shop_license_required");
    assert.equal(calls.length,3);
  }finally{globalThis.fetch=originalFetch}
});



test("verifies Merchant Code and active membership/license in one client request", async () => {
  const originalFetch=globalThis.fetch;
  const calls=[];
  const code="A1B2C3D4E5F6";
  const email="staff."+code.toLowerCase()+"@akstaff.app";
  const hash=createHash("sha256").update(code).digest("hex");
  globalThis.fetch=async(url,options={})=>{
    const u=String(url);calls.push({url:u,options});
    if(u.includes("accounts:lookup"))return new Response(JSON.stringify({users:[{localId:"merchant-staff-uid",email,emailVerified:true}]}),{status:200});
    if(u.includes("/documents/shopMembers/merchant-staff-uid"))return new Response(JSON.stringify({fields:{
      shopId:{stringValue:"shop-verified-uid"},role:{stringValue:"cashier"},status:{stringValue:"active"},
      email:{stringValue:email},merchantStaff:{booleanValue:true},merchantCodeHash:{stringValue:hash},
      name:{stringValue:"Cashier One"},canPrint:{booleanValue:true},expiresAt:{timestampValue:"2099-01-01T00:00:00.000Z"}
    }}),{status:200});
    if(u.includes("/documents/licenses/shop-verified-uid"))return new Response(JSON.stringify({fields:{
      status:{stringValue:"active"},expiresAt:{timestampValue:"2099-01-01T00:00:00.000Z"}
    }}),{status:200});
    throw new Error("Unexpected Firebase request: "+u);
  };
  try{
    const response=await worker.fetch(staffRequest("/staff/verify-login",{apiKey:"test-api-key",code},"Bearer "+testIdToken("password")),{});
    const body=await response.json();
    assert.equal(response.status,200);assert.equal(body.ok,true);
    assert.equal(body.uid,"merchant-staff-uid");assert.equal(body.email,email);
    assert.equal(body.shopId,"shop-verified-uid");assert.equal(body.role,"cashier");
    assert.equal(body.name,"Cashier One");assert.equal(body.canPrint,true);
    assert.equal(body.staffExpiresAt,"2099-01-01T00:00:00.000Z");
    assert.equal(calls.length,3);
  }finally{globalThis.fetch=originalFetch}
});


test("rejects expired or legacy Merchant Codes without a three-day expiry", async () => {
  const originalFetch=globalThis.fetch;
  const code="A1B2C3D4E5F6",email="staff."+code.toLowerCase()+"@akstaff.app";
  const hash=createHash("sha256").update(code).digest("hex");
  let expiry="2000-01-01T00:00:00.000Z";
  globalThis.fetch=async(url)=>{
    const u=String(url);
    if(u.includes("accounts:lookup"))return new Response(JSON.stringify({users:[{localId:"merchant-staff-uid",email,emailVerified:true}]}),{status:200});
    if(u.includes("/documents/shopMembers/"))return new Response(JSON.stringify({fields:{
      shopId:{stringValue:"shop-a"},role:{stringValue:"employee"},status:{stringValue:"active"},
      email:{stringValue:email},merchantStaff:{booleanValue:true},merchantCodeHash:{stringValue:hash},
      expiresAt:{timestampValue:expiry}
    }}),{status:200});
    throw new Error("Expired staff code must be rejected before license lookup");
  };
  try {
    let response=await worker.fetch(staffRequest("/staff/verify-login",{apiKey:"test-api-key",code},"Bearer "+testIdToken("password")),{});
    assert.equal(response.status,403);
    assert.equal((await response.json()).error,"merchant_code_expired");
    expiry="";
    response=await worker.fetch(staffRequest("/staff/verify-login",{apiKey:"test-api-key",code},"Bearer "+testIdToken("password")),{});
    assert.equal(response.status,403);
    assert.equal((await response.json()).error,"merchant_code_expired");
  } finally {globalThis.fetch=originalFetch}
});

test("does not downgrade a Firestore permission denial into an offline-retry response", async () => {
  const originalFetch=globalThis.fetch;let calls=0;
  const code="A1B2C3D4E5F6",email="staff."+code.toLowerCase()+"@akstaff.app";
  globalThis.fetch=async(url)=>{
    calls++;
    if(String(url).includes("accounts:lookup"))return new Response(JSON.stringify({users:[{localId:"staff-uid",email,emailVerified:true}]}),{status:200});
    if(String(url).includes("/documents/shopMembers/staff-uid"))return new Response(JSON.stringify({error:{status:"PERMISSION_DENIED"}}),{status:403});
    throw new Error("Unexpected request: "+url);
  };
  try{
    const response=await worker.fetch(staffRequest("/staff/verify-login",{apiKey:"test-api-key",code},"Bearer "+testIdToken("password")),{});
    assert.equal(response.status,403);
    assert.equal((await response.json()).error,"merchant_membership_permission_denied");
    assert.equal(calls,2);
  }finally{globalThis.fetch=originalFetch}
});

test("rejects invalid Merchant Code or Google token before querying staff data", async () => {
  const originalFetch=globalThis.fetch;let calls=0;
  globalThis.fetch=async()=>{calls++;throw new Error("No Firebase calls expected");};
  try{
    const invalid=await worker.fetch(staffRequest("/staff/verify-login",{apiKey:"test-api-key",code:"BAD"},"Bearer "+testIdToken("password")),{});
    assert.equal(invalid.status,400);assert.equal((await invalid.json()).error,"invalid_merchant_code");
    const google=await worker.fetch(staffRequest("/staff/verify-login",{apiKey:"test-api-key",code:"A1B2C3D4E5F6"},"Bearer "+testIdToken("google.com")),{});
    assert.equal(google.status,403);assert.equal((await google.json()).error,"merchant_password_provider_required");
    assert.equal(calls,0);
  }finally{globalThis.fetch=originalFetch}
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
      email:{stringValue:email},merchantStaff:{booleanValue:true},merchantCodeHash:{stringValue:hash},
      expiresAt:{timestampValue:"2099-01-01T00:00:00.000Z"}
    }}),{status:200});
    if(u.includes("/documents/licenses/"))return new Response(JSON.stringify({fields:{
      status:{stringValue:"active"},expiresAt:{timestampValue:expiry}
    }}),{status:200});
    throw new Error("Unexpected Firebase request: "+u);
  };
  try{
    let response=await worker.fetch(staffRequest("/staff/verify-login",{apiKey:"test-api-key",code},"Bearer "+testIdToken("password")),{});
    assert.equal(response.status,403);assert.equal((await response.json()).error,"merchant_membership_or_permission_invalid");
    status="active";expiry="2000-01-01T00:00:00.000Z";
    response=await worker.fetch(staffRequest("/staff/verify-login",{apiKey:"test-api-key",code},"Bearer "+testIdToken("password")),{});
    assert.equal(response.status,403);assert.equal((await response.json()).error,"active_shop_license_required");
  }finally{globalThis.fetch=originalFetch}
});


test("allows the owner to suspend and reactivate a Merchant Code staff account without releasing its reserved slot", async () => {
  const originalFetch=globalThis.fetch,commits=[];
  globalThis.fetch=async(url,options={})=>{
    const u=String(url);
    if(u.includes("accounts:lookup"))return new Response(JSON.stringify({users:[{localId:"shop-owner-uid",email:"shop@example.com",emailVerified:true}]}),{status:200});
    if(u.includes("/documents/shopMembers/shop-owner-uid"))return new Response(JSON.stringify({error:{status:"NOT_FOUND"}}),{status:404});
    if(u.includes("/documents/licenses/shop-owner-uid"))return new Response(JSON.stringify({fields:{status:{stringValue:"active"},expiresAt:{timestampValue:"2099-01-01T00:00:00.000Z"}}}),{status:200});
    if(u.includes("/documents/shopMembers/staff-uid-123"))return new Response(JSON.stringify({fields:{
      shopId:{stringValue:"shop-owner-uid"},role:{stringValue:"cashier"},status:{stringValue:"suspended"},
      merchantStaff:{booleanValue:true},slotId:{stringValue:"shop-owner-uid_1"}
    }}),{status:200});
    if(u.includes("/documents/shopStaffSlots/shop-owner-uid_1"))return new Response(JSON.stringify({fields:{
      shopId:{stringValue:"shop-owner-uid"},uid:{stringValue:"staff-uid-123"}
    }}),{status:200});
    if(u.endsWith("/documents:commit")){commits.push(JSON.parse(options.body));return new Response(JSON.stringify({writeResults:[{}]}),{status:200});}
    throw new Error("Unexpected request: "+u);
  };
  try{
    const response=await worker.fetch(staffRequest("/staff/status",{apiKey:"test-api-key",memberUid:"staff-uid-123",status:"active"}),{});
    const body=await response.json();
    assert.equal(response.status,200);assert.equal(body.ok,true);assert.equal(body.status,"active");
    const write=commits[0].writes[0];
    assert.deepEqual(write.update.fields,{status:{stringValue:"active"}});
    assert.deepEqual(write.updateMask.fieldPaths,["status"]);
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
    assert.match(html,/AAK POS/);
    assert.doesNotMatch(html,/AK Sale Professional|WHOLESALE COMPANY/);
    assert.ok(html.includes("Version 2.1.317"));
    assert.ok(html.includes("/download/latest.apk"));
    assert.doesNotMatch(html,/github\\.com/);
  }finally{globalThis.fetch=originalFetch}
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
    assert.ok(response.headers.get("Content-Disposition").includes("AAK-POS.apk"));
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
    const response=await worker.fetch(staffRequest("/invoice/create",{apiKey:"test-api-key",saleId:"sale-123"},"Bearer "+testIdToken("password")),{});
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
