import { readFile } from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";

const source = await readFile(new URL("./worker.js", import.meta.url), "utf8");
const { default: worker } = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));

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

test("accepts a verified email-password shop owner with an active direct license", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = String(url); calls.push(u);
    if (u.includes("accounts:lookup")) return new Response(JSON.stringify({ users: [{ email: "shop@example.com", localId: "shop-owner-uid", emailVerified: true }] }), { status: 200 });
    if (u.includes("/documents/shopMembers/")) return new Response(JSON.stringify({ error: { status: "NOT_FOUND" } }), { status: 404 });
    throw new Error("Unexpected Firebase request: " + u);
  };
  try {
    const response = await worker.fetch(staffRequest("/staff/provision", {
      apiKey: "test-api-key", name: "", role: "cashier", password: "strong-pass-123"
    }, "Bearer " + testIdToken("password")), {});
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "staff_name_required");
    assert.equal(calls.length, 2);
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
      apiKey:"test-api-key",name:"Cashier One",role:"cashier",password:"strong-pass-123"
    }),"Bearer "+testIdToken("password"));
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

test("allows Platform Owner POS to provision Merchant Code staff without a shop license", async () => {
  const originalFetch=globalThis.fetch;
  const calls=[];
  globalThis.fetch=async(url,options={})=>{
    const u=String(url);calls.push({url:u,options});
    if(u.includes("accounts:lookup"))return new Response(JSON.stringify({users:[{localId:"platform-owner-uid",email:"painglin102@gmail.com",emailVerified:true}]}),{status:200});
    if(u.includes("/documents/shopStaffSlots/"))return new Response(JSON.stringify({error:{status:"NOT_FOUND"}}),{status:404});
    if(u.includes("accounts:signUp"))return new Response(JSON.stringify({localId:"staff-user-uid-456",idToken:"staff-created-id-token"}),{status:200});
    if(u.includes("accounts:update"))return new Response(JSON.stringify({emailVerified:true}),{status:200});
    if(u.includes("documents:commit"))return new Response(JSON.stringify({writeResults:[{},{}]}),{status:200});
    throw new Error("Unexpected Firebase request: "+u);
  };
  try{
    const response=await worker.fetch(staffRequest("/staff/provision",{
      apiKey:"test-api-key",name:"Owner POS Cashier",role:"cashier",password:"strong-pass-123"
    }, "Bearer "+testIdToken("google.com")), {});
    const body=await response.json();
    assert.equal(response.status,200);
    assert.equal(body.ok,true);
    assert.equal(body.uid,"staff-user-uid-456");
    assert.equal(body.slot,1);
    assert.equal(calls.some(x=>x.url.includes("/documents/licenses/")),false);
    assert.equal(calls.some(x=>x.url.includes("/documents/shopMembers/platform-owner-uid")),false);
    const commit=calls.find(x=>x.url.includes("documents:commit"));
    assert.equal(JSON.parse(commit.options.body).writes[0].update.fields.shopId.stringValue,"platform-owner-uid");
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
