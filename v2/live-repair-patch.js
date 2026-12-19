(function(){
  const api=window.AKLiveRepair;
  if(!api)return;
  api.register("ak-live-repair-self-check",function(){
    return {ok:true,app:"AK Sale Professional",message:"Live repair channel loaded"};
  });
  api.run("ak-live-repair-self-check").then(function(result){
    api.setStatus("ချိတ်ဆက်ပြီး · v"+api.version);
    api.report({type:"patch_loaded",version:api.version,result:result});
  }).catch(function(error){
    api.setStatus("ပြင်ဆင်မှုစနစ် အမှားရှိသည်");
    api.report({type:"patch_error",message:String(error&&error.message||error)});
  });
})();