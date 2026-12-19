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

async function verifyPlatformOwner(request, body, origin) {
  const idToken=bearerToken(request),apiKey=String(body.apiKey||"");
  if(!idToken)return {response:json({ok:false,error:"unauthenticated"},401,origin)};
  if(!apiKey||apiKey.length>200)return {response:json({ok:false,error:"firebase_api_key_required"},400,origin)};
  if(firebaseSignInProvider(idToken)!=="google.com")return {response:json({ok:false,error:"platform_owner_google_login_required"},403,origin)};
  const response=await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key="+encodeURIComponent(apiKey),{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({idToken})
  });
  const payload=await response.json().catch(()=>({})),user=payload.users?.[0];
  if(!response.ok||!user||user.emailVerified!==true||String(user.email||"").trim().toLowerCase()!=="painglin102@gmail.com"){
    return {response:json({ok:false,error:"platform_owner_required"},403,origin)};
  }
  return {idToken,apiKey,uid:user.localId,email:"painglin102@gmail.com"};
}
async function firebaseOwnerAccount(apiKey,email,password) {
  const endpoint="https://identitytoolkit.googleapis.com/v1/";
  let response=await fetch(endpoint+"accounts:signUp?key="+encodeURIComponent(apiKey),{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email,password,returnSecureToken:true})
  });
  let payload=await response.json().catch(()=>({})),created=false;
  if(response.ok&&payload.localId&&payload.idToken)created=true;
  else if(String(payload.error?.message||"")==="EMAIL_EXISTS"){
    response=await fetch(endpoint+"accounts:signInWithPassword?key="+encodeURIComponent(apiKey),{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email,password,returnSecureToken:true})
    });
    payload=await response.json().catch(()=>({}));
    if(!response.ok||!payload.localId||!payload.idToken)throw new Error("email_already_exists_password_mismatch");
  }else{
    const reason=String(payload.error?.message||"shop_account_create_failed");
    throw new Error(reason==="OPERATION_NOT_ALLOWED"?"email_password_provider_disabled":reason.slice(0,140));
  }
  const verified=await fetch(endpoint+"accounts:update?key="+encodeURIComponent(apiKey),{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({idToken:payload.idToken,emailVerified:true,returnSecureToken:true})
  });
  const verifyData=await verified.json().catch(()=>({}));
  if(!verified.ok||verifyData.emailVerified!==true){
    if(created)await fetch(endpoint+"accounts:delete?key="+encodeURIComponent(apiKey),{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({idToken:payload.idToken})
    }).catch(()=>{});
    throw new Error("shop_owner_email_verification_failed");
  }
  return {uid:payload.localId,idToken:payload.idToken,created};
}
function firestoreValueFields(fields) {
  const out={};
  for(const [key,value] of Object.entries(fields)){
    if(value===null||value===undefined)continue;
    if(typeof value==="string")out[key]={stringValue:value};
    else if(typeof value==="boolean")out[key]={booleanValue:value};
    else if(typeof value==="number"&&Number.isInteger(value))out[key]={integerValue:String(value)};
    else if(typeof value==="number")out[key]={doubleValue:value};
  }
  return out;
}
async function ownerProvision(request,origin) {
  let body;try{body=await request.json()}catch{return json({ok:false,error:"invalid_json"},400,origin)}
  const owner=await verifyPlatformOwner(request,body,origin);if(owner.response)return owner.response;
  const email=String(body.email||"").trim().toLowerCase(),shopName=String(body.shopName||"").trim().slice(0,100);
  const password=String(body.password||""),plan=String(body.plan||"30-days");
  const durations={"trial-5-days":5,"30-days":30,"90-days":90,"180-days":180,"365-days":365};
  const days=durations[plan];
  if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)||email==="painglin102@gmail.com")return json({ok:false,error:"invalid_shop_owner_email"},400,origin);
  if(shopName.length<2)return json({ok:false,error:"shop_name_required"},400,origin);
  if(password.length<8||password.length>128)return json({ok:false,error:"password_must_be_8_to_128_characters"},400,origin);
  if(!days)return json({ok:false,error:"invalid_shop_plan"},400,origin);
  const expiryText=String(body.expiresOn||"").trim();
  if(expiryText&&!/^\\d{4}-\\d{2}-\\d{2}$/.test(expiryText))return json({ok:false,error:"invalid_expiry_date"},400,origin);
  const expiresAt=expiryText?new Date(expiryText+"T23:59:59.999+06:30"):new Date(Date.now()+days*86400000);
  if(!Number.isFinite(expiresAt.getTime())||expiresAt.getTime()<=Date.now())return json({ok:false,error:"expiry_must_be_future_date"},400,origin);
  let account;
  try{
    account=await firebaseOwnerAccount(owner.apiKey,email,password);
    const member=await firestoreGet("shopMembers/"+encodeURIComponent(account.uid),owner.idToken);
    if(member.response.ok)return json({ok:false,error:"email_belongs_to_staff_account"},409,origin);
    if(member.response.status!==404)throw new Error("shop_membership_check_failed");
    const license=await firestoreGet("licenses/"+encodeURIComponent(account.uid),owner.idToken);
    if(license.response.ok&&String(license.data.fields?.email?.stringValue||"").toLowerCase()!==email)throw new Error("existing_license_email_mismatch");
    if(!license.response.ok&&license.response.status!==404)throw new Error("license_read_failed");
    const capacity=await firestoreGet("platformMeta/shopCapacity",owner.idToken);
    let activeCount=Number(capacity.data.fields?.activeShopCount?.integerValue||capacity.data.fields?.activeShopCount?.doubleValue||0);
    if(!capacity.response.ok&&capacity.response.status===404){
      const query=await fetch("https://firestore.googleapis.com/v1/projects/"+PROJECT_ID+"/databases/(default)/documents:runQuery",{
        method:"POST",headers:{"Authorization":"Bearer "+owner.idToken,"Content-Type":"application/json"},
        body:JSON.stringify({structuredQuery:{from:[{collectionId:"licenses"}],where:{fieldFilter:{field:{fieldPath:"status"},op:"EQUAL",value:{stringValue:"active"}}}}})
      });
      const rows=await query.json().catch(()=>[]);
      if(!query.ok)throw new Error("shop_capacity_read_failed");
      activeCount=rows.filter(x=>x.document?.fields?.expiresAt?.timestampValue&&Date.parse(x.document.fields.expiresAt.timestampValue)>Date.now()).length;
    }else if(!capacity.response.ok)throw new Error("shop_capacity_read_failed");
    const previousExpiry=Date.parse(license.data.fields?.expiresAt?.timestampValue||"");
    const alreadyActive=license.response.ok&&license.data.fields?.status?.stringValue==="active"&&previousExpiry>Date.now();
    if(!alreadyActive&&activeCount>=10000)throw new Error("shop_capacity_limit_reached");
    const now=new Date().toISOString(),licensePath="projects/"+PROJECT_ID+"/databases/(default)/documents/licenses/"+account.uid;
    const capacityPath="projects/"+PROJECT_ID+"/databases/(default)/documents/platformMeta/shopCapacity";
    const licenseFields=firestoreValueFields({uid:account.uid,email,shopName,industryType:"hardware",status:"active",plan,trial:plan==="trial-5-days",credentialManagedBy:"platform-owner",grantedBy:owner.email});
    licenseFields.expiresAt={timestampValue:expiresAt.toISOString()};
    licenseFields.updatedAt={timestampValue:now};
    licenseFields.createdAt=license.data.fields?.createdAt||{timestampValue:now};
    const nextCount=activeCount+(alreadyActive?0:1);
    const capFields=firestoreValueFields({activeShopCount:nextCount,limit:10000,lastActivatedUid:account.uid});
    capFields.updatedAt={timestampValue:now};
    const writes=[
      {update:{name:licensePath,fields:licenseFields},currentDocument:license.response.ok?{updateTime:license.data.updateTime}:{exists:false}},
      {update:{name:capacityPath,fields:capFields},currentDocument:capacity.response.ok?{updateTime:capacity.data.updateTime}:{exists:false}}
    ];
    const auditId=Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,"0")).join("");
    writes.push({update:{name:"projects/"+PROJECT_ID+"/databases/(default)/documents/platformAuditLogs/"+auditId,fields:firestoreValueFields({action:account.created?"shop_owner_account_created":"shop_owner_password_verified_and_licensed",targetUid:account.uid,targetEmail:email,shopName,plan,actor:owner.email})}});
    const commit=await fetch("https://firestore.googleapis.com/v1/projects/"+PROJECT_ID+"/databases/(default)/documents:commit",{
      method:"POST",headers:{"Authorization":"Bearer "+owner.idToken,"Content-Type":"application/json"},body:JSON.stringify({writes})
    });
    const commitData=await commit.json().catch(()=>({}));
    if(!commit.ok)throw new Error(String(commitData.error?.message||"owner_license_write_failed").slice(0,180));
    return json({ok:true,uid:account.uid,email,shopName,plan,days,expiresAt:expiresAt.toISOString(),created:account.created},200,origin);
  }catch(e){
    if(account?.created&&account.idToken)await cleanupStaffAuth(owner.apiKey,account.idToken);
    const reason=String(e.message||"owner_provision_failed");
    const status=reason.includes("ALREADY_EXISTS")||reason.includes("FAILED_PRECONDITION")?409:reason==="email_already_exists_password_mismatch"?409:reason==="shop_capacity_limit_reached"?409:400;
    return json({ok:false,error:reason},status,origin);
  }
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
      !["google.com","password"].includes(provider)) {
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
function firestoreDocUrl(path) {
  return "https://firestore.googleapis.com/v1/projects/"+PROJECT_ID+"/databases/(default)/documents/"+path;
}
async function firestoreGet(path, idToken) {
  const response=await fetch(firestoreDocUrl(path),{headers:{Authorization:"Bearer "+idToken}});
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
async function staffProvision(request,origin) {
  let body;try{body=await request.json()}catch{return json({ok:false,error:"invalid_json"},400,origin)}
  const owner=await verifyShopOwner(request,body,origin);if(owner.response)return owner.response;
  const name=String(body.name||"").trim().slice(0,80),role=String(body.role||"cashier").toLowerCase(),password=String(body.password||"");
  if(name.length<2)return json({ok:false,error:"staff_name_required"},400,origin);
  if(!["manager","cashier","employee"].includes(role))return json({ok:false,error:"invalid_staff_role"},400,origin);
  if(password.length<8||password.length>128)return json({ok:false,error:"password_must_be_8_to_128_characters"},400,origin);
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
      try{created=await firebaseCreateStaff(owner.apiKey,code,password,name);created.code=code;break}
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
  const asset = release?.assets?.find(x => String(x.name||"").toLowerCase().endsWith(".apk"));
  if (!asset?.url || !asset?.browser_download_url) return null;
  return { tag:release.tag_name||"", version:"2.1.317", publishedAt:release.published_at||"", size:asset.size||0, apiUrl:asset.url, downloadUrl:asset.browser_download_url };
}
async function brandedDownloadPage() {
  const release = await latestPublicApk();
  const version = release?.version || "2.1.317";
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const pathname = url.pathname.replace(/\/+$/, "") || "/";

    // Public download landing page: accept the root URL, with or without a
    // trailing slash, so mobile browsers do not land on a not-found route.
    // These read-only public routes intentionally run before API Origin checks.
    if (request.method === "GET" && (pathname === "/" || pathname === "/download")) return brandedDownloadPage();
    if (request.method === "GET" && pathname === "/download/latest.apk") return proxyLatestApk();

    if (origin && !ALLOWED_ORIGINS.has(origin)) return json({ ok: false, error: "origin_not_allowed" }, 403, null);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (url.pathname === "/owner/provision" && request.method === "POST") return ownerProvision(request,origin);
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
    const headers = new Headers({ "Content-Type": "application/json" });
    headers.set("Authorization", authorization);
    const appCheck = request.headers.get("X-Firebase-AppCheck");
    if (appCheck) headers.set("X-Firebase-AppCheck", appCheck);
    const gmpid = request.headers.get("X-Firebase-GMPID");
    if (gmpid) headers.set("X-Firebase-GMPID", gmpid);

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
