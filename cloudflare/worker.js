// AK Sale Cloudflare gateway for AK Sale POS 2.0 and the legacy Firebase callable backend.
// Owner provisioning authorization and email validation hardened: 2026-11-13.
// This is a restricted proxy, NOT a replacement for Firebase Functions.
// Keep Firebase Auth, Admin SDK checks, Firestore transactions and licenses in Firebase.
const PROJECT_ID = "ak-onlin-sales";
const REGION = "us-central1";
const ALLOWED_FUNCTIONS = new Set([
  "claimShopDevice",
  "listShopDevices",
  "revokeShopDevice",
  "syncPublicShopProfile",
  "listPendingShopProfiles",
  "reviewShopProfile",
  "listPendingAds",
  "reviewSponsoredAd",
  "createShopOwnerAccount",
  "verifyShopOwnerLogin",
  "claimOwnerProvisioning",
  "listPlatformUsers",
  "requestSubscriptionAccess",
  "grantSubscription",
  "setPlatformUserAccess",
  "assignShopStaffRole",
  "createShopInviteCode",
  "claimShopInviteCode",
  "listShopStaff",
  "setShopStaffPrintPermission",
  "publishShopAnnouncement",
  "listShopAnnouncements",
  "removeShopStaff",
  "createCloudBackup",
  "listCloudBackups",
  "restoreCloudBackup",
  "publishGlobalAnnouncement",
  "listGlobalAnnouncements",
  "loadShopWorkspace",
  "saveShopWorkspace",
  "listShopBranches",
  "createShopBranch",
  "updateShopBranch",
  "setShopBranchStatus",
  "createShopSupportTicket",
  "updateShopAccountProfile",
  "updateShopProfile",
  "akAiGenerateAd",
  "akAiSecurityReview"
]);


const ALLOWED_ORIGINS = new Set(["https://rmaynah102-afk.github.io","capacitor://localhost","https://localhost","http://localhost","http://localhost:8100"]);
const STAFF_EMAIL_DOMAIN = "akstaff.app";

function bearerToken(request) {
  const match = (request.headers.get("Authorization") || "").match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : "";
}
function firebaseSignInProvider(idToken) {
  try {
    const part = String(idToken || "").split(".")[1];
    if (!part) return "";
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")));
    return String(payload.firebase?.sign_in_provider || "");
  } catch { return ""; }
}

async function verifyShopOwner(request, body, origin) {
  const idToken = bearerToken(request);
  const apiKey = String(body.apiKey || "");
  if (!idToken) return { response: json({ ok:false, error:"unauthenticated" },401,origin) };
  if (!apiKey || apiKey.length > 200) return { response: json({ ok:false, error:"firebase_api_key_required" },400,origin) };
  const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key="+encodeURIComponent(apiKey), {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({idToken})
  });
  const payload = await response.json().catch(()=>({}));
  const user = payload.users && payload.users[0];
  const provider=firebaseSignInProvider(idToken);
  if (!response.ok || !user || user.emailVerified !== true || !user.localId ||
      !String(user.email||"").includes("@") || String(user.email).toLowerCase() === "painglin102@gmail.com" ||
      provider !== "google.com") {
    return { response: json({ok:false,error:"verified_shop_owner_required"},403,origin) };
  }
  // A secondary shop owner has a different Firebase UID. Resolve the shared
  // tenant from their active owner membership; primary owners keep their UID path.
  let shopId=user.localId;
  const membership=await firestoreGet("shopMembers/"+encodeURIComponent(user.localId),idToken);
  if(membership.response.ok){
    const member=membership.data?.fields||{};
    if(member.role?.stringValue==="owner"&&member.status?.stringValue==="active"&&member.shopId?.stringValue){
      shopId=member.shopId.stringValue;
    }else{
      return {response:json({ok:false,error:"active_shop_owner_membership_required"},403,origin)};
    }
  }else if(membership.response.status!==404){
    return {response:json({ok:false,error:"shop_owner_membership_check_failed"},403,origin)};
  }
  // Accounts without a secondary-owner membership are scoped to their own UID;
  // the active license check below still gates every staff operation.
  return { idToken, apiKey, shopId, uid:user.localId, email:String(user.email).toLowerCase() };
}

/**
 * Spark-compatible Firestore REST transaction primitives.
 *
 * These calls use the signed-in Firebase user's ID token, not an Admin SDK
 * credential or service account. Firestore Security Rules therefore remain
 * the authorization boundary for every read and commit. A transaction token
 * is never accepted from a client; it is created and held inside this Worker
 * request only.
 */
const FIRESTORE_DOCUMENTS_URL = "https://firestore.googleapis.com/v1/projects/" +
  PROJECT_ID + "/databases/(default)/documents";

function requireFirebaseIdToken(idToken) {
  const token = String(idToken || "").trim();
  if (!token || token.length > 8192 || /\\s/.test(token)) {
    throw new Error("A valid Firebase ID token is required.");
  }
  return token;
}

async function firestoreBeginTransaction(idToken) {
  const token = requireFirebaseIdToken(idToken);
  const response = await fetch(FIRESTORE_DOCUMENTS_URL + ":beginTransaction", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ options: { readWrite: {} } })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || typeof payload.transaction !== "string" || !payload.transaction) {
    throw new Error("Firestore transaction could not start (" + response.status + ").");
  }
  return payload.transaction;
}

async function firestoreReadInTransaction(path, idToken, transaction) {
  const token = requireFirebaseIdToken(idToken);
  const normalizedPath = String(path || "").replace(/^\\/+/, "");
  const tx = String(transaction || "");
  if (!normalizedPath || normalizedPath.includes("..") || !tx) {
    throw new Error("Firestore transaction read path or transaction ID is invalid.");
  }
  const response = await fetch(
    FIRESTORE_DOCUMENTS_URL + "/" + normalizedPath +
      "?transaction=" + encodeURIComponent(tx),
    { headers: { Authorization: "Bearer " + token } }
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok && response.status !== 404) {
    throw new Error("Firestore transaction read failed (" + response.status + ").");
  }
  return { exists: response.ok, data: payload, status: response.status };
}

async function firestoreCommitTransaction(idToken, transaction, writes) {
  const token = requireFirebaseIdToken(idToken);
  const tx = String(transaction || "");
  if (!tx || !Array.isArray(writes) || writes.length < 1 || writes.length > 500) {
    throw new Error("Firestore transaction commit payload is invalid.");
  }
  const response = await fetch(FIRESTORE_DOCUMENTS_URL + ":commit", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ transaction: tx, writes })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const status = String(payload.error?.status || "UNKNOWN");
    throw new Error("Firestore transaction commit failed (" + response.status + ", " + status + ").");
  }
  return payload;
}

async function firestoreRollbackTransaction(idToken, transaction) {
  const token = requireFirebaseIdToken(idToken);
  const tx = String(transaction || "");
  if (!tx) return;
  try {
    await fetch(FIRESTORE_DOCUMENTS_URL + ":rollback", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ transaction: tx })
    });
  } catch {
    // Firestore automatically expires abandoned transactions; rollback is best effort.
  }
}

function firestoreDocUrl(path) {
  return "https://firestore.googleapis.com/v1/projects/"+PROJECT_ID+"/databases/(default)/documents/"+path;
}
async function firestoreGet(path, idToken) {
  const headers=idToken?{Authorization:"Bearer "+idToken}:{};
  const response=await fetch(firestoreDocUrl(path),{headers});
  const data=await response.json().catch(()=>({}));
  return {response,data};
}
async function verifyActiveShopLicense(shopId,idToken) {
  const {response,data}=await firestoreGet("licenses/"+encodeURIComponent(shopId),idToken);
  if(!response.ok)return false;
  const fields=data.fields||{};
  const expiry=Date.parse(fields.expiresAt?.timestampValue||"");
  return fields.status?.stringValue==="active" && Number.isFinite(expiry) && expiry>Date.now();
}
function randomMerchantCode() {
  const bytes=new Uint8Array(6);crypto.getRandomValues(bytes);
  return Array.from(bytes,x=>x.toString(16).padStart(2,"0")).join("").toUpperCase();
}

function decodeFirestoreValue(value) {
  if (!value || typeof value !== "object") return null;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("booleanValue" in value) return value.booleanValue;
  if ("timestampValue" in value) return value.timestampValue;
  if ("nullValue" in value) return null;
  if (value.arrayValue) return (value.arrayValue.values || []).map(decodeFirestoreValue);
  if (value.mapValue) return decodeFirestoreFields(value.mapValue.fields || {});
  return null;
}
function decodeFirestoreFields(fields) {
  return Object.fromEntries(Object.entries(fields || {}).map(([key,value]) => [key,decodeFirestoreValue(value)]));
}
function encodeFirestoreValue(value) {
  if (value === null || value === undefined) return {nullValue:null};
  if (typeof value === "string") return {stringValue:value};
  if (typeof value === "boolean") return {booleanValue:value};
  if (typeof value === "number") return Number.isInteger(value) ? {integerValue:String(value)} : {doubleValue:value};
  if (Array.isArray(value)) return {arrayValue:{values:value.map(encodeFirestoreValue)}};
  if (typeof value === "object") return {mapValue:{fields:encodeFirestoreFields(value)}};
  return {stringValue:String(value)};
}
function encodeFirestoreFields(fields) {
  return Object.fromEntries(Object.entries(fields || {}).filter(([,value])=>value!==undefined).map(([key,value])=>[key,encodeFirestoreValue(value)]));
}
async function sha256Hex(value) {
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(String(value)));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
}
function invoiceMoney(value) {
  const n=Number(value||0);
  return (Number.isFinite(n)?n:0).toLocaleString("en-US",{maximumFractionDigits:0})+" ကျပ်";
}
function invoiceEscape(value) {
  return String(value??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
}
async function verifyInvoiceMember(request,body,origin) {
  const idToken=bearerToken(request),apiKey=String(body.apiKey||"");
  if(!idToken)return {response:json({ok:false,error:"unauthenticated"},401,origin)};
  if(!apiKey||apiKey.length>200)return {response:json({ok:false,error:"firebase_api_key_required"},400,origin)};
  const lookup=await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key="+encodeURIComponent(apiKey),{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({idToken})
  });
  const payload=await lookup.json().catch(()=>({})),account=payload.users?.[0],provider=firebaseSignInProvider(idToken);
  if(!lookup.ok||!account?.localId||account.emailVerified!==true||!["google.com","password"].includes(provider))
    return {response:json({ok:false,error:"verified_shop_member_required"},403,origin)};
  const uid=String(account.localId),email=String(account.email||"").toLowerCase();
  if(email==="painglin102@gmail.com"&&provider!=="google.com")return {response:json({ok:false,error:"platform_owner_google_login_required"},403,origin)};
  let shopId=uid,role="owner";
  if(email!=="painglin102@gmail.com") {
    const member=await firestoreGet("shopMembers/"+encodeURIComponent(uid),idToken);
    if(member.response.ok) {
      const fields=decodeFirestoreFields(member.data.fields||{});
      if(fields.status!=="active"||!fields.shopId||!["owner","manager","cashier"].includes(fields.role))
        return {response:json({ok:false,error:"invoice_permission_denied"},403,origin)};
      shopId=String(fields.shopId);role=String(fields.role);
    } else if(member.response.status!==404) {
      return {response:json({ok:false,error:"shop_membership_check_failed"},403,origin)};
    }
    if(!await verifyActiveShopLicense(shopId,idToken))
      return {response:json({ok:false,error:"active_shop_license_required"},403,origin)};
  }
  return {idToken,apiKey,uid,email,shopId,role};
}
async function createPublicInvoice(request,origin) {
  let body;try{body=await request.json()}catch{return json({ok:false,error:"invalid_json"},400,origin)}
  const identity=await verifyInvoiceMember(request,body,origin);if(identity.response)return identity.response;
  const saleId=String(body.saleId||"").trim();
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(saleId))return json({ok:false,error:"invalid_sale_id"},400,origin);
  const salePath="shops/"+encodeURIComponent(identity.shopId)+"/pos/sales/records/"+encodeURIComponent(saleId);
  const profilePath="shops/"+encodeURIComponent(identity.shopId)+"/pos/settings/records/shopProfile";
  const [saleResult,profileResult]=await Promise.all([
    firestoreGet(salePath,identity.idToken),firestoreGet(profilePath,identity.idToken)
  ]);
  if(!saleResult.response.ok)return json({ok:false,error:saleResult.response.status===404?"sale_not_found":"sale_read_failed"},saleResult.response.status===404?404:403,origin);
  const sale=decodeFirestoreFields(saleResult.data.fields||{});
  if(sale.refunded===true)return json({ok:false,error:"refunded_sale_not_shareable"},409,origin);
  const profile=profileResult.response.ok?decodeFirestoreFields(profileResult.data.fields||{}):{};
  const rawItems=Array.isArray(sale.items)?sale.items:[{name:sale.productName||"ပစ္စည်း",qty:sale.qty||0,unit:"ခု",price:sale.price||0,total:sale.total||0}];
  if(rawItems.length>500)return json({ok:false,error:"invoice_item_limit_exceeded"},400,origin);
  const items=rawItems.map(item=>({
    productId:String(item.productId||""),
    name:String(item.name||item.productName||"ပစ္စည်း").slice(0,180),
    qty:Math.max(0,Number(item.qty||0)),
    price:Math.max(0,Number(item.price||0)),
    priceType:String(item.priceType||"retail"),
    unit:String(item.unit||"ခု").slice(0,30),
    total:Math.max(0,Number(item.total??(Number(item.qty||0)*Number(item.price||0))))
  }));
  const random=new Uint8Array(24);crypto.getRandomValues(random);
  const token=Array.from(random,b=>b.toString(16).padStart(2,"0")).join("");
  const tokenHash=await sha256Hex(token),now=new Date(),expiresAt=new Date(now.getTime()+30*24*60*60*1000);
  const invoice={
    tokenHash,shopId:identity.shopId,saleId,
    shopName:String(profile.shopName||"ဆိုင်အမည်").slice(0,120),
    shopAddress:String(profile.address||"").slice(0,240),
    shopPhone:String(profile.phone||"").slice(0,60),
    customer:String(sale.customer||"လက်ငင်းဝယ်သူ").slice(0,120),
    cashier:String(sale.cashier||"").slice(0,80),
    payment:String(sale.payment||"").slice(0,40),
    items,
    subtotal:Math.max(0,Number(sale.subtotal??sale.total??0)),
    discount:Math.max(0,Number(sale.discount||0)),
    total:Math.max(0,Number(sale.total||0)),
    paid:Math.max(0,Number(sale.paid||0)),
    due:Math.max(0,Number(sale.due||0)),
    createdAt:typeof sale.createdAt==="string"?sale.createdAt:now.toISOString(),
    expiresAt:expiresAt.toISOString(),revoked:false
  };
  const endpoint="https://firestore.googleapis.com/v1/projects/"+PROJECT_ID+"/databases/(default)/documents/publicInvoices?documentId="+tokenHash;
  const invoiceFields=encodeFirestoreFields(invoice);
  invoiceFields.createdAt={timestampValue:new Date(invoice.createdAt).toISOString()};
  invoiceFields.expiresAt={timestampValue:expiresAt.toISOString()};
  const created=await fetch(endpoint,{method:"POST",headers:{Authorization:"Bearer "+identity.idToken,"Content-Type":"application/json"},body:JSON.stringify({fields:invoiceFields})});
  if(!created.ok) {
    const error=await created.json().catch(()=>({}));
    return json({ok:false,error:"public_invoice_save_failed",detail:String(error.error?.status||"firestore_error")},403,origin);
  }
  return json({ok:true,url:"https://ak-sale-backend.painglin102.workers.dev/invoice?token="+token,expiresAt:expiresAt.toISOString()},200,origin);
}
async function publicInvoicePage(url) {
  const token=String(url.searchParams.get("token")||"").trim();
  const headers={
    "Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store, max-age=0",
    "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY",
    "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  };
  const page=(status,message)=>new Response("<!doctype html><html lang='my'><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>AK Sale Online ဘောင်ချာ</title><body style='font-family:system-ui,sans-serif;padding:24px;text-align:center'><h2>"+invoiceEscape(message)+"</h2></body></html>",{status,headers});
  if(!/^[a-f0-9]{48}$/.test(token))return page(404,"ဘောင်ချာ Link မမှန်ပါ။");
  const tokenHash=await sha256Hex(token),result=await firestoreGet("publicInvoices/"+tokenHash,"");
  if(!result.response.ok)return page(404,"ဘောင်ချာ Link မတွေ့ပါ။");
  const x=decodeFirestoreFields(result.data.fields||{});
  if(x.revoked===true||!x.expiresAt||Date.parse(x.expiresAt)<=Date.now())return page(410,"ဤ Online ဘောင်ချာ Link သက်တမ်းကုန်သွားပါပြီ။ ဆိုင်သို့ ဆက်သွယ်ပါ။");
  const date=x.createdAt?new Date(x.createdAt).toLocaleString("en-GB",{timeZone:"Asia/Yangon"}):"";
  const rows=(Array.isArray(x.items)?x.items:[]).map(item=>"<tr><td><strong>"+invoiceEscape(item.name)+"</strong></td><td>"+invoiceEscape(item.qty+" "+item.unit)+"</td><td>"+invoiceEscape(invoiceMoney(item.price))+"</td><td class='amount'>"+invoiceEscape(invoiceMoney(item.total))+"</td></tr>").join("");
  const paid=Number(x.paid||0),due=Number(x.due||0),paymentStatus=due>0?"ငွေလက်ကျန်ရှိ":"ပေးချေပြီး";
  const html="<!doctype html><html lang='my'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><meta name='theme-color' content='#101a2b'><title>AK Sale · Online ဘောင်ချာ</title>"+
    "<style>:root{color-scheme:light;--navy:#101a2b;--blue:#183d68;--gold:#c5a45b;--muted:#68778b;--line:#e3e8ef}*{box-sizing:border-box}body{font-family:system-ui,'Noto Sans Myanmar',sans-serif;color:#17253a;margin:0;padding:24px 14px 40px;background:radial-gradient(ellipse at 50% -20%,#e9edf3 0%,#f5f7fa 48%,#e9edf3 100%)}.top{max-width:820px;margin:0 auto 14px;display:flex;align-items:center;justify-content:space-between;color:#526176;font-size:12px;letter-spacing:.08em}.brand{display:flex;align-items:center;gap:9px;font-weight:800;color:#17253a}.mark{width:34px;height:34px;border-radius:10px;background:linear-gradient(145deg,#243f62,#0d1829);border:1px solid var(--gold);display:grid;place-items:center;color:#f2d99b;font-weight:900}.sheet{max-width:820px;margin:auto;background:#fff;border:1px solid #dce2ea;border-radius:18px;overflow:hidden;box-shadow:0 18px 55px #15243a18}.head{position:relative;text-align:center;padding:30px 22px 24px;background:linear-gradient(135deg,#101a2b,#1c3c61);color:#fff;border-bottom:4px solid var(--gold)}.head h1{margin:0;color:#f2d99b;font-size:clamp(22px,4vw,30px);font-weight:850}.head p{margin:5px 0;color:#d8e0ea;font-size:13px}.head .kind{display:inline-block;margin-top:13px;padding:6px 14px;border:1px solid #c5a45b88;border-radius:30px;color:#f5e7c4;font-size:12px;letter-spacing:.04em}.body{padding:24px}.meta{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:22px}.meta>div{padding:13px 15px;background:#f6f8fb;border:1px solid var(--line);border-radius:11px;line-height:1.9;font-size:13px}.meta b{color:#1c3d62}.status{display:inline-block;padding:4px 10px;border-radius:20px;background:"+(due>0?"#fff1dd":"#e5f4ec")+";color:"+(due>0?"#9a5b12":"#17613e")+";font-weight:750;font-size:12px}table{width:100%;border-collapse:collapse}th,td{border-bottom:1px solid var(--line);padding:12px 9px;text-align:left;font-size:13px}th{background:#f0f3f7;color:#314761;font-size:12px;white-space:nowrap}.amount{text-align:right;font-weight:700;white-space:nowrap}.totals{max-width:380px;margin:20px 0 0 auto;padding:15px 17px;background:#f7f8fa;border:1px solid var(--line);border-radius:12px}.totals p{display:flex;justify-content:space-between;gap:18px;margin:7px 0;font-size:13px}.grand{font-size:19px!important;font-weight:850;border-top:1px solid #c5a45b;padding-top:13px;margin-top:13px!important;color:#142d4c}.grand b{color:#9b762e}.note{text-align:center;color:var(--muted);font-size:12px;margin:24px 0 0}.actions{display:flex;justify-content:center;gap:9px;margin:18px auto 0;max-width:820px}.actions button{border:1px solid #b8954d;border-radius:10px;padding:11px 20px;background:linear-gradient(180deg,#244b75,#10233d);color:#fff;font:inherit;font-weight:750;cursor:pointer}.actions span{align-self:center;color:#6d7a8d;font-size:11px}@media(max-width:560px){body{padding:12px 8px 26px}.sheet{border-radius:13px}.head{padding:24px 14px 19px}.body{padding:15px 11px}.meta{grid-template-columns:1fr;gap:8px}th,td{padding:9px 5px;font-size:11px}.totals{padding:12px}.top{padding:0 3px}}@media print{body{background:#fff;padding:0}.top,.actions{display:none}.sheet{max-width:none;border:0;border-radius:0;box-shadow:none}.head{-webkit-print-color-adjust:exact;print-color-adjust:exact}.body{padding:12px}.totals{break-inside:avoid}}</style></head>"+
    "<body><div class='top'><div class='brand'><span class='mark'>AK</span><span>AK SALE PROFESSIONAL</span></div><span>ONLINE RECEIPT</span></div><main class='sheet'><header class='head'><h1>"+invoiceEscape(x.shopName)+"</h1>"+(x.shopAddress?"<p>"+invoiceEscape(x.shopAddress)+"</p>":"")+(x.shopPhone?"<p>ဖုန်း: "+invoiceEscape(x.shopPhone)+"</p>":"")+"<span class='kind'>အွန်လိုင်း အရောင်းဘောင်ချာ</span></header><section class='body'>"+
    "<section class='meta'><div><b>ဘောင်ချာအမှတ်</b><br>"+invoiceEscape(String(x.saleId||"").slice(-12))+"<br><b>ရက်စွဲ</b><br>"+invoiceEscape(date)+"</div><div><b>ဖောက်သည်</b><br>"+invoiceEscape(x.customer||"လက်ငင်းဝယ်သူ")+"<br><b>ငွေပေးချေမှု</b><br>"+invoiceEscape(x.payment||"-")+" &nbsp; <span class='status'>"+paymentStatus+"</span></div></section>"+
    "<div style='overflow-x:auto'><table><thead><tr><th>ပစ္စည်းအမည်</th><th>အရေအတွက်</th><th>တစ်ခုဈေး</th><th class='amount'>စုစုပေါင်း</th></tr></thead><tbody>"+rows+"</tbody></table></div>"+
    "<section class='totals'><p><span>ပစ္စည်းစုစုပေါင်း</span><b>"+invoiceEscape(invoiceMoney(x.subtotal))+"</b></p><p><span>လျှော့ဈေး</span><b>"+invoiceEscape(invoiceMoney(x.discount))+"</b></p><p class='grand'><span>ကျသင့်ငွေ</span><b>"+invoiceEscape(invoiceMoney(x.total))+"</b></p><p><span>ပေးချေပြီး</span><b>"+invoiceEscape(invoiceMoney(paid))+"</b></p><p><span>ကျန်ငွေ</span><b>"+invoiceEscape(invoiceMoney(due))+"</b></p></section>"+
    "<p class='note'>ဤဘောင်ချာသည် AK Sale Professional မှ ထုတ်ပေးသော အွန်လိုင်းဖတ်ရှုရန်မိတ္တူဖြစ်သည်။</p></section></main><div class='actions'><button onclick='window.print()'>Print / PDF သိမ်းရန်</button><span>AK Sale Professional</span></div></body></html>";
  return new Response(html,{status:200,headers});
}

async function firebaseCreateStaff(apiKey,code,password,name) {
  const email="staff."+code.toLowerCase()+"@"+STAFF_EMAIL_DOMAIN;
  const create=await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key="+encodeURIComponent(apiKey),{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email,password,displayName:name,returnSecureToken:true})
  });
  const created=await create.json().catch(()=>({}));
  if(!create.ok||!created.localId||!created.idToken) {
    const reason=String(created.error?.message||"staff_account_create_failed");
    throw new Error(reason==="EMAIL_EXISTS"?"merchant_code_collision":reason.slice(0,120));
  }
  const verified=await fetch("https://identitytoolkit.googleapis.com/v1/accounts:update?key="+encodeURIComponent(apiKey),{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({idToken:created.idToken,emailVerified:true,returnSecureToken:true})
  });
  const verification=await verified.json().catch(()=>({}));
  if(!verified.ok||verification.emailVerified!==true) {
    await fetch("https://identitytoolkit.googleapis.com/v1/accounts:delete?key="+encodeURIComponent(apiKey),{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({idToken:created.idToken})
    }).catch(()=>{});
    throw new Error("staff_email_verification_setup_failed");
  }
  return {uid:created.localId,email,createdToken:created.idToken};
}
async function cleanupStaffAuth(apiKey,idToken) {
  if(!idToken)return;
  await fetch("https://identitytoolkit.googleapis.com/v1/accounts:delete?key="+encodeURIComponent(apiKey),{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({idToken})
  }).catch(()=>{});
}
async function staffVerifyLogin(request, origin) {
  let body;
  try { body = await request.json(); }
  catch { return json({ ok:false, error:"invalid_json" }, 400, origin); }

  const idToken = bearerToken(request);
  const apiKey = String(body.apiKey || "");
  const code = String(body.code || "").trim().toUpperCase();
  if (!idToken) return json({ ok:false, error:"unauthenticated" }, 401, origin);
  if (!apiKey || apiKey.length > 200) return json({ ok:false, error:"firebase_api_key_required" }, 400, origin);
  if (!/^[A-F0-9]{12}$/.test(code)) return json({ ok:false, error:"invalid_merchant_code" }, 400, origin);
  if (firebaseSignInProvider(idToken) !== "password") {
    return json({ ok:false, error:"merchant_password_provider_required" }, 403, origin);
  }

  const authResponse = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key="+encodeURIComponent(apiKey), {
    method:"POST",
    headers:{ "Content-Type":"application/json" },
    body:JSON.stringify({ idToken })
  });
  const authData = await authResponse.json().catch(()=>({}));
  const user = authData.users?.[0];
  const expectedEmail = "staff."+code.toLowerCase()+"@"+STAFF_EMAIL_DOMAIN;
  if (!authResponse.ok || !user?.localId || user.emailVerified !== true ||
      String(user.email || "").trim().toLowerCase() !== expectedEmail) {
    return json({ ok:false, error:"merchant_identity_or_code_invalid" }, 403, origin);
  }

  const memberResult = await firestoreGet("shopMembers/"+encodeURIComponent(user.localId), idToken);
  if (memberResult.response.status === 404) {
    return json({ ok:false, error:"merchant_membership_not_found" }, 403, origin);
  }
  if (!memberResult.response.ok) {
    return json({ ok:false, error:"merchant_membership_check_failed" }, 503, origin);
  }
  const member = memberResult.data?.fields || {};
  const shopId = String(member.shopId?.stringValue || "");
  const role = String(member.role?.stringValue || "");
  const storedEmail = String(member.email?.stringValue || "").trim().toLowerCase();
  const status = String(member.status?.stringValue || "");
  const isMerchantStaff = member.merchantStaff?.booleanValue === true;
  const storedCodeHash = String(member.merchantCodeHash?.stringValue || "").toLowerCase();
  const hashBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  const expectedHash = Array.from(new Uint8Array(hashBytes), x => x.toString(16).padStart(2, "0")).join("");
  if (!shopId || !["manager","cashier","employee"].includes(role) ||
      status !== "active" || !isMerchantStaff || storedEmail !== expectedEmail ||
      storedCodeHash !== expectedHash) {
    return json({ ok:false, error:"merchant_membership_or_permission_invalid" }, 403, origin);
  }

  const licenseResult = await firestoreGet("licenses/"+encodeURIComponent(shopId), idToken);
  if (!licenseResult.response.ok) {
    return json({ ok:false, error:"active_shop_license_required" }, 403, origin);
  }
  const license = licenseResult.data?.fields || {};
  const expiresAt = Date.parse(license.expiresAt?.timestampValue || "");
  if (license.status?.stringValue !== "active" || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    return json({ ok:false, error:"active_shop_license_required" }, 403, origin);
  }

  return json({
    ok:true,
    uid:user.localId,
    email:expectedEmail,
    shopId,
    role,
    name:String(member.name?.stringValue || ""),
    canPrint:member.canPrint?.booleanValue === true,
    licenseExpiresAt:license.expiresAt.timestampValue
  }, 200, origin);
}

async function staffProvision(request,origin) {
  let body;try{body=await request.json()}catch{return json({ok:false,error:"invalid_json"},400,origin)}
  const owner=await verifyShopOwner(request,body,origin);if(owner.response)return owner.response;
  const name=String(body.name||"").trim().slice(0,80),role=String(body.role||"cashier").toLowerCase();
  if(name.length<2)return json({ok:false,error:"staff_name_required"},400,origin);
  if(!["manager","cashier","employee"].includes(role))return json({ok:false,error:"invalid_staff_role"},400,origin);
  if(!await verifyActiveShopLicense(owner.shopId,owner.idToken))return json({ok:false,error:"active_shop_license_required"},403,origin);
  const roleSlots=await Promise.all([1,2,3].map(async slot=>{
    const r=await firestoreGet("shopStaffSlots/"+encodeURIComponent(owner.shopId+"_"+slot),owner.idToken);
    if(r.response.status===404)return null;
    if(!r.response.ok)throw new Error("staff_slot_read_failed");
    const fields=r.data?.fields||{};
    let existingRole=fields.role?.stringValue||"";
    // Backward compatibility: older slot records did not store the role.
    if(!existingRole&&fields.uid?.stringValue){
      const member=await firestoreGet("shopMembers/"+encodeURIComponent(fields.uid.stringValue),owner.idToken);
      existingRole=member.data?.fields?.role?.stringValue||"";
    }
    return {slot,role:existingRole};
  }));
  if(roleSlots.some(x=>x&&x.role===role))return json({ok:false,error:"role_already_filled_"+role},409,origin);
  const slots=await Promise.all(Array.from({length:3},(_,i)=>i+1).map(async slot=>{
    const result=await firestoreGet("shopStaffSlots/"+encodeURIComponent(owner.shopId+"_"+slot),owner.idToken);
    if(result.response.status===404)return slot;
    if(!result.response.ok)throw new Error("staff_slot_read_failed");
    return null;
  }));
  const slot=slots.find(x=>x!==null);
  if(!slot)return json({ok:false,error:"staff_limit_3_reached"},409,origin);
  let created;
  try {
    let lastError;
    for(let attempt=0;attempt<4;attempt++){
      const code=randomMerchantCode();
      try{created=await firebaseCreateStaff(owner.apiKey,code,code,name);created.code=code;break}
      catch(e){lastError=e;if(e.message!=="merchant_code_collision")throw e}
    }
    if(!created)throw lastError||new Error("staff_account_create_failed");
    const now=new Date().toISOString(),slotId=owner.shopId+"_"+slot;
    const memberPath="projects/"+PROJECT_ID+"/databases/(default)/documents/shopMembers/"+created.uid;
    const slotPath="projects/"+PROJECT_ID+"/databases/(default)/documents/shopStaffSlots/"+slotId;
    const hashBytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(created.code));
    const codeHash=Array.from(new Uint8Array(hashBytes),x=>x.toString(16).padStart(2,"0")).join("");
    const commit=await fetch("https://firestore.googleapis.com/v1/projects/"+PROJECT_ID+"/databases/(default)/documents:commit",{
      method:"POST",headers:{"Authorization":"Bearer "+owner.idToken,"Content-Type":"application/json"},
      body:JSON.stringify({writes:[
        {update:{name:memberPath,fields:{
          shopId:{stringValue:owner.shopId},role:{stringValue:role},status:{stringValue:"active"},
          email:{stringValue:created.email},createdAt:{timestampValue:now},createdBy:{stringValue:owner.uid},
          merchantStaff:{booleanValue:true},name:{stringValue:name},merchantCodeHash:{stringValue:codeHash},
          slotId:{stringValue:slotId},canPrint:{booleanValue:false}
        }},currentDocument:{exists:false}},
        {update:{name:slotPath,fields:{
          shopId:{stringValue:owner.shopId},uid:{stringValue:created.uid},slot:{integerValue:String(slot)},
          createdAt:{timestampValue:now},merchantStaff:{booleanValue:true},role:{stringValue:role}
        }},currentDocument:{exists:false}}
      ]})
    });
    const result=await commit.json().catch(()=>({}));
    if(!commit.ok)throw new Error(String(result.error?.message||"staff_membership_write_failed").slice(0,180));
    return json({ok:true,uid:created.uid,code:created.code,name,role,slot},200,origin);
  } catch(e) {
    if(created)await cleanupStaffAuth(owner.apiKey,created.createdToken);
    const reason=String(e.message||"staff_provision_failed");
    const status=reason.includes("ALREADY_EXISTS")||reason.includes("FAILED_PRECONDITION")?409:400;
    return json({ok:false,error:reason},status,origin);
  }
}
async function staffList(request,origin) {
  let body;try{body=await request.json()}catch{return json({ok:false,error:"invalid_json"},400,origin)}
  const owner=await verifyShopOwner(request,body,origin);if(owner.response)return owner.response;
  if(!await verifyActiveShopLicense(owner.shopId,owner.idToken))return json({ok:false,error:"active_shop_license_required"},403,origin);
  const response=await fetch("https://firestore.googleapis.com/v1/projects/"+PROJECT_ID+"/databases/(default)/documents:runQuery",{
    method:"POST",headers:{"Authorization":"Bearer "+owner.idToken,"Content-Type":"application/json"},
    body:JSON.stringify({structuredQuery:{from:[{collectionId:"shopMembers"}],where:{fieldFilter:{
      field:{fieldPath:"shopId"},op:"EQUAL",value:{stringValue:owner.shopId}
    }}}})
  });
  const data=await response.json().catch(()=>[]);
  if(!response.ok)return json({ok:false,error:"staff_list_failed"},response.status,origin);
  const members=(Array.isArray(data)?data:[]).filter(x=>x.document).map(x=>{
    const d=x.document,fields=d.fields||{};
    return {uid:d.name.split("/").pop(),name:fields.name?.stringValue||"",role:fields.role?.stringValue||"",
      status:fields.status?.stringValue||"",merchantStaff:fields.merchantStaff?.booleanValue===true};
  }).filter(x=>x.merchantStaff);
  return json({ok:true,maxStaff:3,members},200,origin);
}
async function staffRevoke(request,origin) {
  let body;try{body=await request.json()}catch{return json({ok:false,error:"invalid_json"},400,origin)}
  const owner=await verifyShopOwner(request,body,origin);if(owner.response)return owner.response;
  if(!await verifyActiveShopLicense(owner.shopId,owner.idToken))return json({ok:false,error:"active_shop_license_required"},403,origin);
  const uid=String(body.memberUid||"").trim();
  if(!/^[A-Za-z0-9_-]{10,128}$/.test(uid)||uid===owner.shopId)return json({ok:false,error:"invalid_staff_uid"},400,origin);
  const {response,data}=await firestoreGet("shopMembers/"+encodeURIComponent(uid),owner.idToken);
  if(!response.ok)return json({ok:false,error:"staff_not_found"},404,origin);
  const fields=data.fields||{};
  if(fields.shopId?.stringValue!==owner.shopId||fields.merchantStaff?.booleanValue!==true)
    return json({ok:false,error:"staff_not_found"},404,origin);
  const slotId=fields.slotId?.stringValue,now=new Date().toISOString();
  const memberPath="projects/"+PROJECT_ID+"/databases/(default)/documents/shopMembers/"+uid;
  const writes=[{update:{name:memberPath,fields:{...fields,status:{stringValue:"suspended"},revokedAt:{timestampValue:now}}},updateMask:{fieldPaths:["status","revokedAt"]}}];
  if(slotId&&slotId.startsWith(owner.shopId+"_")){
    writes.push({delete:"projects/"+PROJECT_ID+"/databases/(default)/documents/shopStaffSlots/"+slotId});
  }
  const commit=await fetch("https://firestore.googleapis.com/v1/projects/"+PROJECT_ID+"/databases/(default)/documents:commit",{
    method:"POST",headers:{"Authorization":"Bearer "+owner.idToken,"Content-Type":"application/json"},body:JSON.stringify({writes})
  });
  if(!commit.ok){const error=await commit.json().catch(()=>({}));return json({ok:false,error:String(error.error?.message||"staff_revoke_failed").slice(0,180)},400,origin)}
  return json({ok:true},200,origin);
}

const RELEASE_REPO = "rmaynah102-afk/Ak-online-sales";
const DOWNLOAD_NAME = "AK-POS-Wholesale-Company-Software.apk";
async function latestPublicApk() {
  const response = await fetch("https://api.github.com/repos/"+RELEASE_REPO+"/releases/latest", {
    headers: { "Accept":"application/vnd.github+json", "User-Agent":"AK-POS-Download-Service" }
  });
  if (!response.ok) return null;
  const release = await response.json().catch(()=>null);
  const tag=String(release?.tag_name||"");
  const versionMatch=tag.match(/^v?(\d+\.\d+\.\d+)(?:[-+].*)?$/);
  const asset = release?.assets?.find(x => String(x.name||"").toLowerCase().endsWith(".apk"));
  if (!versionMatch || !asset?.url || !asset?.browser_download_url) return null;
  return { tag, version:versionMatch[1], publishedAt:release.published_at||"", size:asset.size||0, apiUrl:asset.url, downloadUrl:asset.browser_download_url };
}
async function brandedDownloadPage() {
  const release = await latestPublicApk();
  const version = release?.version || "မထုတ်ဝေရသေး";
  const status = release ? "အသစ်ဆုံး Public APK အသင့်ရှိပါသည်။" : "Public Release APK ကို ပြင်ဆင်နေဆဲဖြစ်သည်။";
  const button = release ? '<a class="download" href="/download/latest.apk">APK ကို တိုက်ရိုက် Download လုပ်ရန်</a>' : '<button disabled>APK မထုတ်ဝေရသေးပါ</button>';
  const size = release ? (release.size/1048576).toFixed(1)+" MB" : "မထုတ်ဝေရသေး";
  const html = '<!doctype html><html lang="my"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#10233f"><title>AK POS & Wholesale Company Software</title><style>*{box-sizing:border-box}body{margin:0;background:#eef2f7;color:#17263d;font:16px system-ui,"Noto Sans Myanmar",sans-serif}.wrap{max-width:720px;margin:7vh auto;padding:20px}.card{background:#fff;border:1px solid #d7dfeb;border-radius:20px;padding:28px;box-shadow:0 12px 36px #17263d12}.brand{font-size:13px;letter-spacing:2px;color:#a77b22;font-weight:800}.logo{font-size:34px;font-weight:900;margin:12px 0 4px;color:#122b4d}.sub{color:#53647a;line-height:1.7}.version{display:inline-block;background:#edf2f8;padding:8px 12px;border-radius:9px;margin:16px 0;font-weight:700}.download,button{display:block;text-align:center;background:#173d68;color:white;text-decoration:none;border:0;border-radius:12px;padding:16px;font-weight:800;font-size:17px;width:100%;margin:12px 0}.download:active{opacity:.85}.meta{font-size:13px;color:#65748a;line-height:1.8}.steps{background:#f6f8fb;padding:14px 18px;border-radius:12px;line-height:1.9;margin-top:20px}footer{font-size:12px;color:#738196;text-align:center;margin:18px}</style></head><body><main class="wrap"><section class="card"><div class="brand">AK POS & WHOLESALE COMPANY</div><div class="logo">AK Sale Professional</div><div class="sub">ကုန်မာနှင့် လက်ကား/လက်လီ အရောင်းအဝယ် စီမံခန့်ခွဲမှု Software</div><div class="version">Version '+version+'</div><p>'+status+'</p>'+button+'<div class="meta">APK ဖိုင်အရွယ်အစား: '+size+'<br>Android Application · Signed Release APK</div><div class="steps"><b>တပ်ဆင်နည်း</b><br>၁။ Download ကိုနှိပ်ပါ။<br>၂။ Download ပြီးလျှင် APK ဖိုင်ကိုဖွင့်ပါ။<br>၃။ Android က ခွင့်ပြုချက်တောင်းပါက ဒီ Browser မှ Install ခွင့်ပြုပါ။<br>၄။ Install ကိုနှိပ်ပြီး AK Sale ကိုဖွင့်ပါ။</div></section><footer>AK POS & Wholesale Company Software · Official Download</footer></main></body></html>';
  return new Response(html,{status:200,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"public, max-age=120","X-Content-Type-Options":"nosniff"}});
}
async function proxyLatestApk() {
  const release = await latestPublicApk();
  if (!release) return new Response("Public APK မထုတ်ဝေရသေးပါ။",{status:404,headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store"}});
  const upstream = await fetch(release.downloadUrl,{headers:{"User-Agent":"AK-POS-Download-Service"},redirect:"follow"});
  if (!upstream.ok || !upstream.body) return new Response("APK Download ဝန်ဆောင်မှု ယာယီမရနိုင်ပါ။",{status:502});
  const headers = new Headers();
  headers.set("Content-Type","application/vnd.android.package-archive");
  headers.set("Content-Disposition",'attachment; filename="'+DOWNLOAD_NAME+'"');
  headers.set("Cache-Control","public, max-age=300");
  headers.set("X-Content-Type-Options","nosniff");
  headers.set("Content-Length",String(release.size));
  headers.set("X-AK-Software-Version",release.version);
  return new Response(upstream.body,{status:200,headers});
}

function corsHeaders(origin) {
  // The native Android app and GitHub Pages site both call this gateway.
  // Authentication and authorization remain enforced by Firebase upstream.
  return {
    "Access-Control-Allow-Origin": origin && ALLOWED_ORIGINS.has(origin) ? origin : "null",
    "Access-Control-Allow-Methods": "POST, OPTIONS, GET",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Firebase-AppCheck, X-Firebase-GMPID",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

export { firestoreBeginTransaction, firestoreReadInTransaction, firestoreCommitTransaction, firestoreRollbackTransaction };\n\nexport default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const pathname = url.pathname.replace(/\/+$/, "") || "/";

    // The Company Control Center is served as a separate static portal on the same
    // AK edge host. Firebase remains its authenticated source of truth.
    const isCompanyResource = pathname === "/company"
      || pathname.startsWith("/company/")
      || pathname === "/firebase-config.js"
      || pathname === "/v2/icon.svg";
    if (request.method === "GET" && isCompanyResource) {
      if (!env.ASSETS || typeof env.ASSETS.fetch !== "function") {
        return json({ ok: false, error: "company_portal_assets_unavailable" }, 503, origin);
      }
      const assetUrl = new URL(request.url);
      if (pathname === "/company") assetUrl.pathname = "/company/";
      return env.ASSETS.fetch(new Request(assetUrl, request));
    }

    // Public download landing page: accept the root URL, with or without a
    // trailing slash, so mobile browsers do not land on a not-found route.
    // These read-only public routes intentionally run before API Origin checks.
    if (request.method === "GET" && (pathname === "/" || pathname === "/download")) return brandedDownloadPage();
    if (request.method === "GET" && pathname === "/download/latest.apk") return proxyLatestApk();
    if (request.method === "GET" && pathname === "/invoice") return publicInvoicePage(url);

    if (origin && !ALLOWED_ORIGINS.has(origin)) return json({ ok: false, error: "origin_not_allowed" }, 403, null);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (url.pathname === "/owner/provision" && request.method === "POST") return json({ ok:false, error:"google_owner_invitation_required" },410,origin);
    if (url.pathname === "/invoice/create" && request.method === "POST") return createPublicInvoice(request, origin);
    if (url.pathname === "/staff/verify-login" && request.method === "POST") return staffVerifyLogin(request, origin);
    if (url.pathname === "/staff/provision" && request.method === "POST") return staffProvision(request, origin);
    if (url.pathname === "/staff/list" && request.method === "POST") return staffList(request, origin);
    if (url.pathname === "/staff/revoke" && request.method === "POST") return staffRevoke(request, origin);

    if (url.pathname === "/health" && request.method === "GET") {
      return json({
        ok: true,
        service: "ak-sale-gateway",
        status: "owner-and-staff-provision-ready",
        serviceAccountConfigured: false,
        serviceAccountRequired: false,
        upstream: "Cloudflare Worker Firebase Admin REST",
        firebaseCallableProxy: "legacy-only; still requires Firebase Functions",
        project: PROJECT_ID,
        region: REGION,
        allowedCallableFunctions: ALLOWED_FUNCTIONS.size,
        note: "Firebase remains the authoritative backend; this Worker only forwards allowlisted callable requests."
      }, 200, origin);
    }

    const match = url.pathname.match(/^\/call\/([A-Za-z0-9_]+)$/);
    if (!match) return json({ ok: false, error: "not_found" }, 404, origin);
    if (request.method !== "POST") {
      return json({ ok: false, error: "method_not_allowed" }, 405, origin);
    }

    const functionName = match[1];
    if (!ALLOWED_FUNCTIONS.has(functionName)) {
      return json({ ok: false, error: "function_not_allowed" }, 404, origin);
    }

    const contentType = request.headers.get("Content-Type") || "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return json({ ok: false, error: "json_required" }, 415, origin);
    }

    // Do not accept unauthenticated requests at the edge. Firebase verifies
    // the forwarded ID token and performs the actual per-function authorization.
    const authorization = request.headers.get("Authorization");
    if (!authorization || !/^Bearer\s+\S+$/i.test(authorization)) {
      return json({ ok: false, error: "unauthenticated" }, 401, origin);
    }

    const upstream = `https://${REGION}-${PROJECT_ID}.cloudfunctions.net/${functionName}`;
    // Use a plain header record so the bearer token is preserved consistently
    // by both Cloudflare fetch and the Node-based Worker regression harness.
    const headers = {
      "Content-Type": "application/json",
      "Authorization": authorization
    };
    const appCheck = request.headers.get("X-Firebase-AppCheck");
    if (appCheck) headers["X-Firebase-AppCheck"] = appCheck;
    const gmpid = request.headers.get("X-Firebase-GMPID");
    if (gmpid) headers["X-Firebase-GMPID"] = gmpid;

    try {
      const upstreamResponse = await fetch(upstream, {
        method: "POST",
        headers,
        body: await request.arrayBuffer(),
        redirect: "manual"
      });
      const responseHeaders = new Headers(corsHeaders(origin));
      responseHeaders.set("Content-Type", upstreamResponse.headers.get("Content-Type") || "application/json");
      responseHeaders.set("Cache-Control", "no-store");
      return new Response(upstreamResponse.body, {
        status: upstreamResponse.status,
        statusText: upstreamResponse.statusText,
        headers: responseHeaders
      });
    } catch {
      return json({ ok: false, error: "upstream_unavailable" }, 502, origin);
    }
  }
};
