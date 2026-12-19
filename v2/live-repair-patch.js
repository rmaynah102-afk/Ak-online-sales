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
  function installRepairSettings() {
    var root = document.getElementById("tab-printer");
    if (!root || document.getElementById("akLiveRepairAuto")) return;
    var panel = document.createElement("div");
    panel.className = "card";
    panel.style.margin = "10px 0";
    panel.innerHTML = '<h3>Live Repair အလိုအလျောက် စောင့်ကြည့်မှု</h3><p class="muted">App ဖွင့်ထားချိန်တွင် ပြင်ဆင်ချက်အသစ်ကို အလိုအလျောက်စစ်ဆေးမည်။</p><label><input id="akLiveRepairAuto" type="checkbox" checked> အလိုအလျောက်စစ်ဆေးမှု ဖွင့်ထားရန်</label><label>စစ်ဆေးချိန်ကာလ <select id="akLiveRepairInterval"><option value="5">၅ မိနစ်</option><option value="15" selected>၁၅ မိနစ်</option><option value="30">၃၀ မိနစ်</option><option value="60">၆၀ မိနစ်</option></select></label><p id="akLiveRepairSettingsStatus" class="muted">Live Repair Settings</p>';
    root.insertBefore(panel, root.firstChild);
    var auto = document.getElementById("akLiveRepairAuto");
    var interval = document.getElementById("akLiveRepairInterval");
    var status = document.getElementById("akLiveRepairSettingsStatus");
    var readAuto = function () { try { return localStorage.getItem("ak_live_repair_auto") !== "false"; } catch (_) { return true; } };
    var readInterval = function () { try { var n = Number(localStorage.getItem("ak_live_repair_interval") || 15); return [5, 15, 30, 60].indexOf(n) >= 0 ? n : 15; } catch (_) { return 15; } };
    var minutes = readInterval(), lastAuto = 0, timer = null;
    var originalCheck = api.check.bind(api);
    var nativeSettings = typeof api.setAutoEnabled === "function" && typeof api.setIntervalMinutes === "function";
    if (!nativeSettings) {
      api.check = function (force) {
        if (!force) {
          if (!readAuto()) return Promise.resolve({ ok: true, disabled: true });
          var now = Date.now();
          if (lastAuto && now - lastAuto < minutes * 60000) return Promise.resolve({ ok: true, throttled: true });
          lastAuto = now;
        }
        return originalCheck(force);
      };
      var schedule = function () {
        if (timer) clearInterval(timer);
        timer = setInterval(function () { if (document.visibilityState !== "hidden" && navigator.onLine && readAuto()) api.check(false); }, minutes * 60000);
      };
      api.setAutoEnabled = function (enabled) {
        try { localStorage.setItem("ak_live_repair_auto", enabled ? "true" : "false"); } catch (_) {}
        status.textContent = enabled ? "အလိုအလျောက် Live Repair ဖွင့်ထားသည်။" : "အလိုအလျောက် Live Repair ပိတ်ထားသည်။";
        if (enabled) api.check(false);
      };
      api.setIntervalMinutes = function (value) {
        var n = Number(value);
        if ([5, 15, 30, 60].indexOf(n) < 0) return;
        minutes = n;
        try { localStorage.setItem("ak_live_repair_interval", String(n)); } catch (_) {}
        schedule();
        status.textContent = "Live Repair ကို " + n + " မိနစ်တစ်ကြိမ် စစ်ဆေးရန် သိမ်းပြီးပါပြီ။";
      };
      schedule();
    }
    document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible" && navigator.onLine && readAuto()) api.check(false); });
    auto.checked = readAuto();
    interval.value = String(readInterval());
    auto.addEventListener("change", function () { api.setAutoEnabled(auto.checked); });
    interval.addEventListener("change", function () { api.setIntervalMinutes(interval.value); });
    status.textContent = "Live Repair " + (auto.checked ? "အလိုအလျောက်ဖွင့်ထားသည်" : "ကိုယ်တိုင်စစ်ဆေးမှုသာ ဖွင့်ထားသည်") + " · " + interval.value + " မိနစ်";
  }

  function installReliableUpdateCheck() {
    var oldButton = document.getElementById("akAppUpdateCheck");
    if (!oldButton) return;
    var button = oldButton.cloneNode(true);
    oldButton.replaceWith(button);
    var label = document.getElementById("akAppUpdateStatus");
    button.addEventListener("click", async function () {
      if (button.disabled) return;
      button.disabled = true;
      if (label) label.textContent = "APK Release စစ်ဆေးနေသည်...";
      try {
        var url = "https://api.github.com/repos/rmaynah102-afk/Ak-online-sales/releases/latest";
        var response = await fetch(url + "?t=" + Date.now(), {
          headers: { Accept: "application/vnd.github+json" },
          cache: "no-store", credentials: "omit", mode: "cors"
        });
        if (response.status === 404) {
          if (label) label.textContent = "APK Update Release မတင်ရသေးပါ။ လက်ရှိ APK ကို ဆက်သုံးနိုင်သည်။";
          return;
        }
        if (!response.ok) throw new Error("GitHub Release HTTP " + response.status);
        var release = await response.json();
        var match = String(release.tag_name || "").match(/(\d+\.\d+\.\d+)/);
        if (!match) throw new Error("Release Version မတွေ့ပါ");
        var current = String(window.AK_APP_VERSION || "2.0.0"), latest = match[1];
        var a = latest.split(".").map(Number), b = current.split(".").map(Number), newer = false;
        for (var i = 0; i < 3; i++) {
          if ((a[i] || 0) > (b[i] || 0)) { newer = true; break; }
          if ((a[i] || 0) < (b[i] || 0)) break;
        }
        var asset = (release.assets || []).find(function (x) { return x.name === "AK-Sale-POS.apk" || x.name === "app-release.apk"; });
        if (newer && asset) {
          if (label) label.textContent = "Update အသစ်ရှိသည် · v" + latest;
          if (window.confirm("AK Sale APK v" + latest + " ရှိသည်။ Release စာမျက်နှာဖွင့်မလား?")) window.location.href = release.html_url;
        } else if (newer) {
          if (label) label.textContent = "Update v" + latest + " ရှိသော်လည်း APK ဖိုင်မတင်ရသေးပါ။";
        } else {
          if (label) label.textContent = "နောက်ဆုံး APK ဗားရှင်း အသုံးပြုနေသည် · v" + current;
        }
      } catch (error) {
        if (label) label.textContent = "Release စစ်ဆေးမှု မအောင်မြင်ပါ။ GitHub Releases ကိုဖွင့်ရန် ထပ်နှိပ်ပါ။";
        button.textContent = "Release စာမျက်နှာဖွင့်ရန်";
        button.onclick = function () { window.location.href = "https://github.com/rmaynah102-afk/Ak-online-sales/releases"; };
        api.report({ type: "update_check_error", message: String(error && error.message || error) });
      } finally { button.disabled = false; }
    });
  }
  function installReliableTabNavigation() {
    document.addEventListener("click", function (event) {
      var button = event.target && event.target.closest ? event.target.closest("button[data-tab]") : null;
      if (!button) return;
      var tab = String(button.getAttribute("data-tab") || "");
      var allowed = ["products","sales","purchases","people","expenses","reports","printer","ads","backup","shopinfo"];
      if (allowed.indexOf(tab) < 0) return;
      if (!document.getElementById("tabs")) return;
      event.preventDefault();
      document.querySelectorAll("#tabs button[data-tab]").forEach(function (item) {
        item.classList.toggle("active", item.getAttribute("data-tab") === tab);
      });
      allowed.forEach(function (name) {
        var panel = document.getElementById("tab-" + name);
        if (panel) panel.classList.toggle("hidden", name !== tab);
      });
      api.report({ type: "tab_opened", tab: tab });
    }, true);
  }
  function applyLoginPolicy() {
    var type = document.getElementById("loginType");
    var mode = type ? type.value : "shop";
    var shop = mode === "shop";
    var staff = mode === "staff";
    var owner = mode === "owner";
    showForMode("shopLoginFields", false);
    showForMode("shopPasswordLoginBtn", false);
    showForMode("shopGoogleBtn", shop);
    showForMode("showLegacyMigrationBtn", false);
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
  installReliableUpdateCheck();
  installReliableTabNavigation();
  installRepairSettings();
  applyLoginPolicy();
  var type = document.getElementById("loginType");
  if (type) type.addEventListener("change", applyLoginPolicy);
  api.register("ak-login-policy-check", function () {
    applyLoginPolicy();
    return {
      ok: true,
      policy: "shop-owner-google-only; platform-owner-google; staff-merchant-code",
      shopGoogleLoginVisible: !!document.getElementById("shopGoogleBtn") &&
        document.getElementById("shopGoogleBtn").hidden === false,
      apkUpdateButtonVisible: !!document.getElementById("akAppUpdateCheck"),
      repairSettingsVisible: !!document.getElementById("akLiveRepairAuto")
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
