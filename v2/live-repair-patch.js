(function () {
  "use strict";
  var api = window.AKLiveRepair;
  if (!api) return;
  function showForMode(id, visible) {
    var el = document.getElementById(id);
    if (!el) return;
    el.hidden = !visible;
    el.style.display = visible ? "" : "none";
    if (el.classList) el.classList.toggle("hidden", !visible);
  }
  function applyLoginPolicy() {
    var type = document.getElementById("loginType");
    var mode = type ? type.value : "shop";
    var shop = mode === "shop";
    var staff = mode === "staff";
    var owner = mode === "owner";
    showForMode("shopLoginFields", shop);
    showForMode("shopPasswordLoginBtn", shop);
    showForMode("shopGoogleBtn", shop);
    showForMode("showLegacyMigrationBtn", shop);
    showForMode("emailLoginFields", owner);
    showForMode("ownerGoogleBtn", owner);
    showForMode("merchantStaffFields", staff);
    showForMode("staffMerchantCodeBtn", staff);
    ["staffGoogleBtn", "claimStaffInviteBtn", "loginBtn"].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) { el.hidden = true; el.style.display = "none"; }
    });
  }
  applyLoginPolicy();
  var type = document.getElementById("loginType");
  if (type) type.addEventListener("change", applyLoginPolicy);
  api.register("ak-login-policy-check", function () {
    applyLoginPolicy();
    return {
      ok: true,
      policy: "shop-owner-gmail-password; platform-owner-google; staff-merchant-code",
      shopPasswordLoginVisible: !!document.getElementById("shopPasswordLoginBtn") &&
        document.getElementById("shopPasswordLoginBtn").hidden === false
    };
  });
  api.run("ak-login-policy-check").then(function (result) {
    api.setStatus("ချိတ်ဆက်ပြီး · v" + api.version);
    api.report({ type: "patch_loaded", version: api.version, result: result });
  }).catch(function (error) {
    api.setStatus("ပြင်ဆင်မှုစနစ် အမှားရှိသည်");
    api.report({ type: "patch_error", message: String(error && error.message || error) });
  });
})();
