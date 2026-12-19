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
  function installUpdateButton() {
    if (document.getElementById("akAppUpdateCheck")) return;
    var host = document.querySelector(".header-tools") || document.querySelector("header");
    if (!host) return;
    var button = document.createElement("button");
    button.id = "akAppUpdateCheck";
    button.type = "button";
    button.className = "secondary";
    button.textContent = "APK Update စစ်ရန်";
    var label = document.createElement("small");
    label.id = "akAppUpdateStatus";
    label.textContent = "APK Update စစ်ရန် နှိပ်ပါ";
    button.addEventListener("click", async function () {
      button.disabled = true;
      label.textContent = "နောက်ဆုံး APK ဗားရှင်း စစ်ဆေးနေသည်...";
      try {
        var response = await fetch("https://api.github.com/repos/rmaynah102-afk/Ak-online-sales/releases/latest", {
          headers: { Accept: "application/vnd.github+json" }, cache: "no-store"
        });
        if (!response.ok) throw new Error("GitHub Release HTTP " + response.status);
        var release = await response.json();
        var match = String(release.tag_name || "").match(/(\d+\.\d+\.\d+)/);
        if (!match) throw new Error("APK Release Version မမှန်ပါ");
        var latest = match[1], current = String(window.AK_APP_VERSION || "0.0.0");
        var parts = function (x) { return (x.match(/\d+/g) || []).map(Number); };
        var a = parts(latest), b = parts(current), newer = false;
        for (var i = 0; i < Math.max(a.length, b.length); i++) {
          if ((a[i] || 0) > (b[i] || 0)) { newer = true; break; }
          if ((a[i] || 0) < (b[i] || 0)) break;
        }
        var asset = (release.assets || []).find(function (x) { return x.name === "AK-Sale-POS.apk"; });
        if (!asset) throw new Error("Signed APK ဖိုင် မတွေ့ပါ");
        if (newer) {
          label.textContent = "Update အသစ်ရှိသည် · " + latest + " (လက်ရှိ " + current + ")";
          if (window.confirm("AK Sale APK ဗားရှင်းအသစ် " + latest + " ရှိပါသည်။ Download စာမျက်နှာသို့ သွားမလား?")) {
            window.location.href = release.html_url;
          }
        } else {
          label.textContent = "နောက်ဆုံး APK အသုံးပြုနေသည် · " + current;
        }
      } catch (error) {
        label.textContent = "APK Update စစ်မရပါ: " + String(error && error.message || error);
      } finally {
        button.disabled = false;
      }
    });
    host.insertBefore(button, host.firstChild);
    host.insertBefore(label, button.nextSibling);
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
  installUpdateButton();
  applyLoginPolicy();
  var type = document.getElementById("loginType");
  if (type) type.addEventListener("change", applyLoginPolicy);
  api.register("ak-login-policy-check", function () {
    applyLoginPolicy();
    return {
      ok: true,
      policy: "shop-owner-gmail-password; platform-owner-google; staff-merchant-code",
      shopPasswordLoginVisible: !!document.getElementById("shopPasswordLoginBtn") &&
        document.getElementById("shopPasswordLoginBtn").hidden === false,
      apkUpdateButtonVisible: !!document.getElementById("akAppUpdateCheck")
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
