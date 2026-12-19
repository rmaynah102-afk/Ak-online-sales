(function(){
"use strict";
const ROOT="https://raw.githubusercontent.com/rmaynah102-afk/Ak-online-sales/ak-sale-professional-repair-2026-12-19/v2/";
const MANIFEST=ROOT+"live-repair-manifest.json";
const fixes=new Map(),reports=[];
let checking=false,lastCheck=null,lastError=null,appliedVersion="",intervalTimer=null;
const AUTO_KEY="ak_live_repair_auto",INTERVAL_KEY="ak_live_repair_interval";
function autoEnabled(){try{return localStorage.getItem(AUTO_KEY)!=="false"}catch(_){return true}}
function intervalMinutes(){try{const n=Number(localStorage.getItem(INTERVAL_KEY)||15);return [5,15,30,60].includes(n)?n:15}catch(_){return 15}}
function settingsStatus(value){const el=document.getElementById("akLiveRepairSettingsStatus");if(el)el.textContent=value}
function scheduleAutoCheck(){if(intervalTimer)clearInterval(intervalTimer);intervalTimer=setInterval(()=>{if(document.visibilityState!=="hidden"&&navigator.onLine&&autoEnabled())api.check(false)},intervalMinutes()*60*1000);}
const statusEl=()=>document.getElementById("akLiveRepairStatus");
const buttonEl=()=>document.getElementById("akLiveRepairCheck");
function setStatus(value){const el=statusEl();if(el)el.textContent="Live Repair: "+value;}
function report(item){reports.push({at:new Date().toISOString(),...item});if(reports.length>40)reports.shift();}
const api=window.AKLiveRepair={
 version:"0.0.0",status:"starting",
 setStatus(value){setStatus(value);},
 report,
 register(name,fn){if(typeof name!=="string"||typeof fn!=="function")throw new Error("Invalid live repair registration");fixes.set(name,fn);},
 async run(name,payload){const fn=fixes.get(name);if(!fn)throw new Error("Live repair fix not found: "+name);return await fn(payload);},
 getDiagnostics(){return {status:this.status,version:this.version,appliedVersion,lastCheck,lastError,online:navigator.onLine,autoEnabled:autoEnabled(),intervalMinutes:intervalMinutes(),registeredFixes:[...fixes.keys()],recentReports:reports.slice(-12)};},
 setAutoEnabled(enabled){try{localStorage.setItem(AUTO_KEY,enabled?"true":"false")}catch(_){}settingsStatus(enabled?"အလိုအလျောက် Live Repair ဖွင့်ထားသည်။":"အလိုအလျောက် Live Repair ပိတ်ထားသည်။ ကိုယ်တိုင်စစ်ဆေးမှု ဆက်လက်အသုံးပြုနိုင်သည်။");if(enabled)this.check(false);},
 setIntervalMinutes(value){const n=Number(value);if(![5,15,30,60].includes(n))return;try{localStorage.setItem(INTERVAL_KEY,String(n))}catch(_){}scheduleAutoCheck();settingsStatus("Live Repair ကို "+n+" မိနစ်တစ်ကြိမ် စစ်ဆေးရန် သိမ်းပြီးပါပြီ။");},
 async check(force){
  if(checking)return {ok:false,busy:true};
  checking=true;const btn=buttonEl();if(btn)btn.disabled=true;
  this.status="checking";setStatus("စစ်ဆေးနေသည်");
  try{
   if(!force&&!autoEnabled()){this.status="auto-disabled";setStatus("အလိုအလျောက် စစ်ဆေးမှု ပိတ်ထားသည်");return {ok:true,disabled:true};}
   if(!navigator.onLine)throw new Error("အင်တာနက်ချိတ်ဆက်မှုမရှိပါ");
   const mr=await fetch(MANIFEST+"?t="+Date.now(),{cache:"no-store",credentials:"omit",mode:"cors",referrerPolicy:"no-referrer"});
   if(!mr.ok)throw new Error("Repair manifest HTTP "+mr.status);
   const manifest=await mr.json();
   if(typeof manifest.version!=="string"||!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(manifest.version))throw new Error("Repair version မမှန်ပါ");
   if(manifest.script!==ROOT+"live-repair-patch.js")throw new Error("Repair source ခွင့်ပြုထားသောနေရာမဟုတ်ပါ");
   if(typeof manifest.sha256!=="string"||!/^[a-f0-9]{64}$/i.test(manifest.sha256))throw new Error("Repair checksum မမှန်ပါ");
   if(appliedVersion===manifest.version&&!force){
    this.version=manifest.version;this.status="up-to-date";lastCheck=new Date().toISOString();lastError=null;
    setStatus("နောက်ဆုံးဗားရှင်း · v"+manifest.version);return {ok:true,unchanged:true,version:manifest.version};
   }
   const pr=await fetch(manifest.script+"?v="+encodeURIComponent(manifest.version)+"&t="+Date.now(),{cache:"no-store",credentials:"omit",mode:"cors",referrerPolicy:"no-referrer"});
   if(!pr.ok)throw new Error("Repair patch HTTP "+pr.status);
   const source=await pr.text();
   if(source.length>300000)throw new Error("Repair patch အရွယ်အစားကန့်သတ်ချက်ကျော်နေသည်");
   if(!crypto?.subtle)throw new Error("ဤ Android WebView တွင် checksum စစ်ဆေးမှု မရပါ");
   const normalized=source.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n");
   const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(normalized));
   const actual=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
   if(actual.toLowerCase()!==manifest.sha256.toLowerCase())throw new Error("Repair checksum မကိုက်ညီပါ · expected "+manifest.sha256.slice(0,12)+" / actual "+actual.slice(0,12));
   const node=document.createElement("script");
   node.textContent=source+"\n//# sourceURL=ak-sale-live-repair-"+manifest.version+".js";
   (document.head||document.documentElement).appendChild(node);node.remove();
   appliedVersion=manifest.version;this.version=manifest.version;this.status="applied";lastCheck=new Date().toISOString();lastError=null;
   report({type:"patch_applied",version:manifest.version});
   setStatus("ပြင်ဆင်မှုတင်ပြီး · v"+manifest.version);
   return {ok:true,version:manifest.version};
  }catch(error){
   lastError=String(error&&error.message||error);this.status="unavailable";lastCheck=new Date().toISOString();
   setStatus("မရနိုင်ပါ · "+lastError);report({type:"check_error",message:lastError});
   return {ok:false,error:lastError};
  }finally{checking=false;if(btn)btn.disabled=false;}
 }
};
const btn=buttonEl();if(btn)btn.addEventListener("click",()=>api.check(true));
const autoToggle=document.getElementById("akLiveRepairAuto"),intervalSelect=document.getElementById("akLiveRepairInterval");
if(autoToggle){autoToggle.checked=autoEnabled();autoToggle.addEventListener("change",()=>api.setAutoEnabled(autoToggle.checked));}
if(intervalSelect){intervalSelect.value=String(intervalMinutes());intervalSelect.addEventListener("change",()=>api.setIntervalMinutes(intervalSelect.value));}
settingsStatus("Live Repair "+(autoEnabled()?"အလိုအလျောက်ဖွင့်ထားသည်":"ကိုယ်တိုင်စစ်ဆေးမှုသာ ဖွင့်ထားသည်")+" · "+intervalMinutes()+" မိနစ်");
scheduleAutoCheck();
window.addEventListener("online",()=>api.check(false));
window.addEventListener("focus",()=>{if(document.visibilityState!=="hidden")api.check(false)});
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"&&navigator.onLine&&autoEnabled())api.check(false)});
api.check(false);
})();