(function () {
  "use strict";
  var api = window.AKLiveRepair;
  if (!api) return;
  var hidden = ["shopLoginFields", "shopPasswordLoginBtn", "staffGoogleBtn", "claimStaffInviteBtn", "showLegacyMigrationBtn", "legacyMigrationPanel"];
  function applyLoginPolicy() {
    hidden.forEach(function (id) {
      var el = document.getElementById(id);
      if (el) { el.hidden = true; el.style.display = "none"; }
    });
    var legacy = document.getElementById("loginBtn");
    if (legacy) { legacy.hidden = true; legacy.style.display = "none"; }
  }
  applyLoginPolicy();
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", applyLoginPolicy, { once: true });
  var type = document.getElementById("loginType");
  if (type) type.addEventListener("change", applyLoginPolicy);
  api.register("ak-login-policy-check", function () {
    applyLoginPolicy();
    return { ok: true, policy: "shop-owner-google-only; platform-owner-google-only; staff-merchant-code", hiddenLegacyControls: hidden };
  });
  api.run("ak-login-policy-check").then(function (result) {
    api.setStatus("ချိတ်ဆက်ပြီး · v" + api.version);
    api.report({ type: "patch_loaded", version: api.version, result: result });
  }).catch(function (error) {
    api.setStatus("ပြင်ဆင်မှုစနစ် အမှားရှိသည်");
    api.report({ type: "patch_error", message: String(error && error.message || error) });
  });
})();
