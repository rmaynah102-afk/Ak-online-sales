const CACHE="ak-sale-pos-cache-10";
const FIREBASE_ASSETS=[
 "https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js",
 "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth-compat.js",
 "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-compat.js",
 "https://www.gstatic.com/firebasejs/10.12.2/firebase-functions-compat.js"
];
const CORE=["./","./index.html","./manifest.webmanifest","./icon.svg","./firebase-config.js"];
self.addEventListener("install",event=>{
 event.waitUntil((async()=>{
  const cache=await caches.open(CACHE);
  await cache.addAll(CORE).catch(()=>{});
  await Promise.all(FIREBASE_ASSETS.map(async url=>{
   try{const response=await fetch(url,{mode:"no-cors",cache:"reload"});if(response)await cache.put(url,response)}catch(_){}
  }));
 })());
});
self.addEventListener("message",event=>{if(event.data&&event.data.type==="AK_SKIP_WAITING")self.skipWaiting();});
self.addEventListener("activate",event=>{
 event.waitUntil((async()=>{
  const keys=await caches.keys();
  await Promise.all(keys.filter(key=>key.startsWith("ak-sale-pos-cache-")&&key!==CACHE).map(key=>caches.delete(key)));
  await self.clients.claim();
  const clients=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  for(const client of clients)client.postMessage({type:"AK_UPDATE_ACTIVATED"});
 })());
});
self.addEventListener("fetch",event=>{
 const request=event.request,url=new URL(request.url);
 if(request.method!=="GET")return;
 const isFirebaseAsset=url.origin==="https://www.gstatic.com"&&url.pathname.startsWith("/firebasejs/10.12.2/");
 if(url.origin!==self.location.origin&&!isFirebaseAsset)return;
 if(request.mode==="navigate"||url.pathname.endsWith("/index.html")||url.pathname==="/"){
  event.respondWith(fetch(request).then(response=>{
   if(response.ok){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(request,copy));}
   return response;
  }).catch(()=>caches.match(request).then(cached=>cached||caches.match("./index.html"))));
  return;
 }
 event.respondWith(caches.match(request).then(cached=>{
  const network=fetch(request).then(response=>{
   if(response&&(response.ok||response.type==="opaque")){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(request,copy));}
   return response;
  });
  return cached||network.catch(()=>caches.match(request));
 }));
});
