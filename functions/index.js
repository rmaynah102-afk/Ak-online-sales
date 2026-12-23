const functions = require("firebase-functions");
const admin = require("firebase-admin");
const crypto = require("crypto");
const { defineSecret } = require("firebase-functions/params");
const OPENAI_API_KEY = defineSecret("OPENAI_API_KEY");
// Sole platform owner; fixed allowlist, never client-configurable.
const OWNER_EMAIL = "painglin102@gmail.com";
// Provisional platform cap for the first multi-thousand-shop rollout; validate with staged load tests.
const MAX_ACTIVE_SHOPS = 50;

admin.initializeApp();
const db = admin.firestore();

exports.startTrial = functions.auth.user().onCreate(async (user) => {
  const email = String(user.email || "").trim().toLowerCase();
  const uid = String(user.uid || "").trim();
  if (!uid || !email) return null;
  const licenseRef = db.collection("licenses").doc(uid);
  const memberRef = db.collection("shopMembers").doc(uid);
  const ownerInviteRef = db.collection("pendingOwnerInvites").doc(email);
  // Transactionally avoid creating a customer trial license for an invited
  // shop owner or staff member. This also closes the sign-up / invite-claim race.
  const staffInviteQuery = db.collection("shopInviteCodes")
    .where("email", "==", email).limit(10);
  await db.runTransaction(async tx => {
    const [licenseSnap, memberSnap, ownerInviteSnap, staffInviteSnap] = await Promise.all([
      tx.get(licenseRef), tx.get(memberRef), tx.get(ownerInviteRef), tx.get(staffInviteQuery)
    ]);
    if (licenseSnap.exists || memberSnap.exists) return null;
    const now = Date.now();
    const ownerInvite = ownerInviteSnap.data() || {};
    const ownerPending = ownerInviteSnap.exists &&
      ["pending", "pending-secondary"].includes(String(ownerInvite.status || "")) &&
      ownerInvite.expiresAt && ownerInvite.expiresAt.toMillis() > now;
    const staffPending = staffInviteSnap.docs.some(doc => {
      const invite = doc.data() || {};
      return invite.status === "pending" && invite.expiresAt &&
        typeof invite.expiresAt.toMillis === "function" && invite.expiresAt.toMillis() > now;
    });
    if (ownerPending || staffPending) return null;
    tx.create(licenseRef, {
      uid, email: user.email || "",
      status: "pending_payment",
      plan: "awaiting-owner-approval",
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return null;
  });
  return null;
});


async function setShopOwnerClaims(uid) {
  const userRecord = await admin.auth().getUser(uid);
  await admin.auth().setCustomUserClaims(uid, {
    ...(userRecord.customClaims || {}),
    shopId: uid,
    shopRole: "owner"
  });
}

async function setShopMemberOwnerClaims(uid, shopId) {
  if (!uid || !shopId || uid === shopId) {
    throw new functions.https.HttpsError("invalid-argument", "ဒုတိယဆိုင်ရှင် Shop ID မမှန်ပါ။");
  }
  const userRecord = await admin.auth().getUser(uid);
  await admin.auth().setCustomUserClaims(uid, {
    ...(userRecord.customClaims || {}),
    shopId,
    shopRole: "owner"
  });
}

async function enforceCustomerShopCapacity(tx, uid, currentLicenseSnap) {
  // A shared lock document serializes every new activation/renewal across shops.
  // The active license query is re-counted inside the same transaction so expired
  // and suspended shops release capacity automatically.
  const capacityRef = db.collection("platformMeta").doc("shopCapacity");
  const activeQuery = db.collection("licenses").where("status", "==", "active");
  const [capacitySnap, activeSnap] = await Promise.all([
    tx.get(capacityRef),
    tx.get(activeQuery)
  ]);
  const now = Date.now();
  const activeOwners = activeSnap.docs.filter(doc => {
    const item = doc.data() || {};
    const email = String(item.email || "").trim().toLowerCase();
    const expiry = item.expiresAt && typeof item.expiresAt.toMillis === "function"
      ? item.expiresAt.toMillis() : 0;
    return email !== OWNER_EMAIL && expiry > now;
  });
  const targetAlreadyActive = activeOwners.some(doc => doc.id === uid);
  if (!targetAlreadyActive && activeOwners.length >= MAX_ACTIVE_SHOPS) {
    throw new functions.https.HttpsError("resource-exhausted",
      "Platform Owner က ခွင့်ပြုထားသော ဆိုင်အရေအတွက် ပြည့်နေပါပြီ။ ဆိုင်ဟောင်းတစ်ဆိုင်ကို Suspend လုပ်ခြင်း သို့မဟုတ် သက်တမ်းကုန်ပြီးမှ အသစ်ဖွင့်နိုင်ပါမည်။");
  }
  tx.set(capacityRef, {
    activeShopCount: activeOwners.length + (targetAlreadyActive ? 0 : 1),
    limit: MAX_ACTIVE_SHOPS,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    lastActivatedUid: uid
  }, { merge: true });
}

exports.createShopOwnerAccount = functions.https.onCall(async (data, context) => {
  const actor = requireAdmin(context);
  const email = String(data.email || "").trim().toLowerCase();
  const secondEmail = String(data.secondEmail || "").trim().toLowerCase();
  const shopName = String(data.shopName || "").trim().slice(0, 100);
  const industryType = String(data.industryType || "general").trim().toLowerCase();
  const allowedIndustryTypes = new Set(["general","grocery","hardware","electronics","mobile","gold","restaurant","cosmetics","fashion","auto_parts","pharmacy","construction","wholesale","beauty","hotel","laundry","stationery","online","other"]);
  const expiryDateText = String(data.expiresOn || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email === OWNER_EMAIL) throw new functions.https.HttpsError("invalid-argument", "ဆိုင်ရှင် Gmail လိပ်စာ မမှန်ပါ။");
  if (secondEmail && (!/^[^ @]+@[^ @]+[.][^ @]+$/.test(secondEmail) || secondEmail === email || secondEmail === OWNER_EMAIL)) throw new functions.https.HttpsError("invalid-argument", "ဒုတိယ Gmail ထည့်ပါက ပထမ Gmail နှင့် မတူရပါ။");
  if (shopName.length < 2) throw new functions.https.HttpsError("invalid-argument", "ဆိုင်အမည် အနည်းဆုံး ၂ လုံးထည့်ပါ။");
  if (!allowedIndustryTypes.has(industryType)) throw new functions.https.HttpsError("invalid-argument", "ဆိုင်အမျိုးအစား မမှန်ပါ။");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDateText)) throw new functions.https.HttpsError("invalid-argument", "သက်တမ်းကုန်မည့်ရက်ကို ရွေးပါ။");
  const expiryDate = new Date(expiryDateText + "T23:59:59.999+06:30");
  if (!Number.isFinite(expiryDate.getTime()) || expiryDate.getTime() <= Date.now()) throw new functions.https.HttpsError("invalid-argument", "သက်တမ်းကုန်မည့်ရက်သည် ယနေ့ထက် နောက်ကျရမည်။");
  let existing = null;
  try { existing = await admin.auth().getUserByEmail(email); } catch (e) { if (e.code !== "auth/user-not-found") throw e; }
  if (existing && (existing.uid === context.auth.uid || existing.customClaims?.platformAdmin === true || existing.customClaims?.shopId)) {
    throw new functions.https.HttpsError("permission-denied", "ဤ Gmail ကို ဆိုင်ရှင်အကောင့်အဖြစ် မသတ်မှတ်နိုင်ပါ။");
  }
  if (existing) {
    const member = await db.collection("shopMembers").doc(existing.uid).get();
    if (member.exists) throw new functions.https.HttpsError("failed-precondition", "ဤ Gmail သည် ဝန်ထမ်းအကောင့်ဖြစ်နေသည်။");
  }
  if (secondEmail) {
    let secondUser = null;
    try { secondUser = await admin.auth().getUserByEmail(secondEmail); } catch (e) { if (e.code !== "auth/user-not-found") throw e; }
    if (secondUser && (secondUser.uid === context.auth.uid || secondUser.customClaims?.platformAdmin === true || secondUser.customClaims?.shopId)) throw new functions.https.HttpsError("permission-denied", "ဒုတိယ Gmail သည် အခြားဆိုင် သို့မဟုတ် Platform Owner အကောင့်နှင့် ချိတ်ထားပြီးဖြစ်သည်။");
    if (secondUser) { const secondMember = await db.collection("shopMembers").doc(secondUser.uid).get(); if (secondMember.exists) throw new functions.https.HttpsError("failed-precondition", "ဒုတိယ Gmail သည် ဝန်ထမ်း သို့မဟုတ် အခြားဆိုင်အကောင့်ဖြစ်နေသည်။"); }
    const secondInviteSnap = await db.collection("pendingOwnerInvites").doc(secondEmail).get();
    if (secondInviteSnap.exists && ["pending","claimed","pending-secondary","claimed-secondary"].includes(String(secondInviteSnap.data()?.status || ""))) throw new functions.https.HttpsError("already-exists", "ဒုတိယ Gmail ကို အခြားဆိုင်နှင့် ချိတ်ထားပြီးဖြစ်သည်။");
  }
  const inviteRef = db.collection("pendingOwnerInvites").doc(email);
  const secondaryRef = secondEmail ? db.collection("pendingOwnerInvites").doc(secondEmail) : null;
  const legacySecondaryRef = secondEmail ? db.collection("pendingCoOwnerInvites").doc(secondEmail) : null;
  const invite = {
    email, secondEmail: secondEmail || "", shopName, industryType, status: "pending",
    platformOwnerApproved: true,
    expiresAt: admin.firestore.Timestamp.fromDate(expiryDate),
    invitedBy: actor, updatedAt: admin.firestore.FieldValue.serverTimestamp()
  };
  await db.runTransaction(async tx => {
    const refs = [inviteRef];
    if (secondaryRef) refs.push(secondaryRef, legacySecondaryRef);
    const snapshots = await Promise.all(refs.map(ref => tx.get(ref)));
    const priorPrimary = snapshots[0];
    const priorSecondary = secondEmail ? snapshots[1] : null;
    const priorLegacySecondary = secondEmail ? snapshots[2] : null;
    if (priorPrimary.exists && ["pending","claimed","pending-secondary","claimed-secondary"].includes(String(priorPrimary.data()?.status || ""))) {
      throw new functions.https.HttpsError("already-exists", "ဤ Google Account ကို ဆိုင်တစ်ဆိုင်နှင့် ချိတ်ထားပြီးဖြစ်သည်။");
    }
    if (priorSecondary?.exists && ["pending","claimed","pending-secondary","claimed-secondary"].includes(String(priorSecondary.data()?.status || ""))) {
      throw new functions.https.HttpsError("already-exists", "ဒုတိယ Gmail ကို အခြားဆိုင်နှင့် ချိတ်ထားပြီးဖြစ်သည်။");
    }
    if (priorLegacySecondary?.exists && priorLegacySecondary.data()?.status === "pending" &&
        priorLegacySecondary.data()?.expiresAt?.toMillis?.() > Date.now()) {
      throw new functions.https.HttpsError("already-exists", "ဒုတိယ Gmail ကို အခြားဆိုင်က ဖိတ်ထားပြီးဖြစ်သည်။");
    }
    tx.set(inviteRef, invite);
    if (secondaryRef) tx.set(secondaryRef, {
      email: secondEmail, primaryEmail: email, shopName, industryType,
      status: "pending-secondary", secondaryOwner: true, platformOwnerApproved: true,
      createdByPlatformOwner: actor,
      expiresAt: invite.expiresAt, invitedBy: actor,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
  });
  await db.collection("platformAuditLogs").add({
    action: "shop_owner_email_invited", targetEmail: email, secondOwnerEmail: secondEmail || null, shopName, industryType,
    expiresAt: invite.expiresAt, actor, createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, email, secondEmail: secondEmail || null, shopName, industryType, expiresAt: expiryDate.toISOString(), invitationPending: true, secondOwnerPending: !!secondEmail };
});

// Called only after Firebase Email Link sign-in has verified the exact invited Gmail.
exports.claimOwnerProvisioning = functions.https.onCall(async (data, context) => {
  if (!context.auth || context.auth.token.email_verified !== true || context.auth.token.firebase?.sign_in_provider !== "google.com") throw new functions.https.HttpsError("unauthenticated", "Google Gmail ဖြင့် အတည်ပြုပြီး Login ဝင်ပါ။");
  const email = String(context.auth.token.email || "").trim().toLowerCase();
  if (!email || email === OWNER_EMAIL) throw new functions.https.HttpsError("permission-denied", "Customer Gmail မမှန်ပါ။");
  const inviteRef = db.collection("pendingOwnerInvites").doc(email);
  const inviteSnap = await inviteRef.get();
  if (inviteSnap.exists && inviteSnap.data()?.secondaryOwner === true) {
    const secondaryInvite = inviteSnap.data() || {};
    const shopId = String(secondaryInvite.shopId || "");
    if (!secondaryInvite.platformOwnerApproved || !secondaryInvite.createdByPlatformOwner ||
        !shopId || !secondaryInvite.expiresAt || secondaryInvite.expiresAt.toMillis() <= Date.now()) {
      throw new functions.https.HttpsError("failed-precondition", "ဒုတိယဆိုင်ရှင်အတွက် Platform Owner ခွင့်ပြုချက် သို့မဟုတ် ဆိုင်ချိတ်ဆက်မှု မပြည့်စုံသေးပါ။");
    }
    if (context.auth.uid === shopId) throw new functions.https.HttpsError("permission-denied", "ဒုတိယ Gmail သည် ပထမဆိုင်ရှင် Gmail နှင့် မတူရပါ။");
    const licenseRef = db.collection("licenses").doc(shopId);
    const ownLicenseRef = db.collection("licenses").doc(context.auth.uid);
    const memberRef = db.collection("shopMembers").doc(context.auth.uid);
    const [licenseSnap, memberSnap, ownLicenseSnap] = await Promise.all([licenseRef.get(), memberRef.get(), ownLicenseRef.get()]);
    const license = licenseSnap.data() || {};
    if (ownLicenseSnap.exists) {
      const own = ownLicenseSnap.data() || {};
      if (String(own.email || "").toLowerCase() !== email ||
          own.status !== "pending_payment" || own.plan !== "awaiting-owner-approval") {
        throw new functions.https.HttpsError("already-exists", "ဤဒုတိယ Gmail တွင် သီးခြားဆိုင် License ရှိပြီးသားဖြစ်သည်။");
      }
    }
    if (!licenseSnap.exists || license.status !== "active" || !license.expiresAt || license.expiresAt.toMillis() <= Date.now()) {
      throw new functions.https.HttpsError("permission-denied", "ဆိုင်သက်တမ်းကုန်နေသည် သို့မဟုတ် ပိတ်ထားသည်။");
    }
    if (secondaryInvite.status === "claimed-secondary" && secondaryInvite.claimedUid === context.auth.uid) {
      const member = memberSnap.data() || {};
      if (!memberSnap.exists || member.shopId !== shopId || member.role !== "owner" || member.status !== "active") {
        throw new functions.https.HttpsError("permission-denied", "ဒုတိယဆိုင်ရှင်အဖွဲ့ဝင် အခြေအနေ မမှန်ပါ။");
      }
      await setShopMemberOwnerClaims(context.auth.uid, shopId);
      return { ok: true, status: "active", shopId, role: "owner", secondaryOwner: true };
    }
    if (secondaryInvite.status !== "pending-secondary") {
      throw new functions.https.HttpsError("permission-denied", "ဤဒုတိယ Gmail ဖိတ်ကြားချက်ကို အသုံးပြုပြီး သို့မဟုတ် ပိတ်ထားသည်။");
    }
    if (memberSnap.exists) {
      const member = memberSnap.data() || {};
      if (member.shopId !== shopId || member.role !== "owner" || member.status !== "active" || member.email !== email) {
        throw new functions.https.HttpsError("already-exists", "ဤ Gmail သည် ဝန်ထမ်း သို့မဟုတ် အခြားဆိုင်အကောင့်နှင့် ချိတ်ထားပြီးဖြစ်သည်။");
      }
    }
    const userRecord = await admin.auth().getUser(context.auth.uid);
    await db.runTransaction(async tx => {
      const [currentInvite, currentLicense, currentMember, ownLicense] = await Promise.all([
        tx.get(inviteRef), tx.get(licenseRef), tx.get(memberRef), tx.get(ownLicenseRef)
      ]);
      const current = currentInvite.data() || {};
      const currentLicenseData = currentLicense.data() || {};
      if (!currentInvite.exists || current.status !== "pending-secondary" || current.email !== email ||
          current.shopId !== shopId || !current.platformOwnerApproved || !current.createdByPlatformOwner ||
          !current.expiresAt || current.expiresAt.toMillis() <= Date.now()) {
        throw new functions.https.HttpsError("permission-denied", "Platform Owner ၏ ဒုတိယ Gmail ခွင့်ပြုချက် မရှိတော့ပါ။");
      }
      if (!currentLicense.exists || currentLicenseData.status !== "active" || !currentLicenseData.expiresAt ||
          currentLicenseData.expiresAt.toMillis() <= Date.now()) {
        throw new functions.https.HttpsError("permission-denied", "ဆိုင်သက်တမ်းကုန်နေသည် သို့မဟုတ် ပိတ်ထားသည်။");
      }
      if (ownLicense.exists) {
        const own = ownLicense.data() || {};
        if (String(own.email || "").toLowerCase() !== email ||
            own.status !== "pending_payment" || own.plan !== "awaiting-owner-approval") {
          throw new functions.https.HttpsError("already-exists", "ဤဒုတိယ Gmail တွင် သီးခြားဆိုင် License ရှိပြီးသားဖြစ်သည်။");
        }
        tx.delete(ownLicenseRef);
      }
      if (currentMember.exists) {
        const member = currentMember.data() || {};
        if (member.shopId !== shopId || member.role !== "owner" || member.status !== "active" || member.email !== email) {
          throw new functions.https.HttpsError("already-exists", "ဤ Gmail သည် ဝန်ထမ်း သို့မဟုတ် အခြားဆိုင်အကောင့်နှင့် ချိတ်ထားပြီးဖြစ်သည်။");
        }
      } else {
        tx.create(memberRef, {
          shopId, role: "owner", status: "active", merchantStaff: false,
          email, displayName: userRecord.displayName || "",
          createdBy: shopId, createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
      tx.update(inviteRef, {
        status: "claimed-secondary", claimedUid: context.auth.uid,
        claimedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      tx.update(licenseRef, {
        secondEmail: email, secondaryOwnerUid: context.auth.uid,
        secondaryOwnerVerified: true,
        secondaryOwnerVerifiedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    });
    await setShopMemberOwnerClaims(context.auth.uid, shopId);
    await db.collection("platformAuditLogs").add({
      action: "secondary_shop_owner_google_verified", targetUid: context.auth.uid,
      targetEmail: email, shopId, actor: "platform-owner-approved-invite",
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return { ok: true, status: "active", shopId, role: "owner", secondaryOwner: true };
  }
  if (inviteSnap.exists) {
    const invite = inviteSnap.data() || {};
    if (invite.email !== email) throw new functions.https.HttpsError("permission-denied", "ဤ Gmail Invitation မမှန်ပါ။");
    if (invite.status === "claimed" && invite.claimedUid === context.auth.uid) {
      const existingSnap = await db.collection("licenses").doc(context.auth.uid).get();
      const existing = existingSnap.data() || {};
      if (existingSnap.exists && existing.email === email && existing.status === "active" &&
          existing.expiresAt && existing.expiresAt.toMillis() > Date.now()) {
        await setShopOwnerClaims(context.auth.uid);
        return { ok: true, status: "active", shopId: context.auth.uid, role: "owner" };
      }
      throw new functions.https.HttpsError("permission-denied", "Owner က အကောင့်ပိတ်ထားသည် သို့မဟုတ် သက်တမ်းကုန်နေသည်။");
    }
    const licenseRef = db.collection("licenses").doc(context.auth.uid);
    await db.runTransaction(async tx => {
      const currentInviteSnap = await tx.get(inviteRef);
      if (!currentInviteSnap.exists) throw new functions.https.HttpsError("permission-denied", "Gmail Invitation မရှိတော့ပါ။");
      const currentInvite = currentInviteSnap.data() || {};
      if (currentInvite.email !== email || currentInvite.status !== "pending") {
        throw new functions.https.HttpsError("permission-denied", "ဤ Gmail Invitation ကို Owner က ပိတ်ထားသည် သို့မဟုတ် အသုံးပြုပြီးဖြစ်သည်။");
      }
      if (!currentInvite.expiresAt || currentInvite.expiresAt.toMillis() <= Date.now()) {
        throw new functions.https.HttpsError("failed-precondition", "အကောင့်သက်တမ်းကုန်နေသည်။ Owner ထံ ဆက်သွယ်ပါ။");
      }
      const existingLicenseSnap = await tx.get(licenseRef);
      const existingLicense = existingLicenseSnap.exists ? existingLicenseSnap.data() || {} : {};
      await enforceCustomerShopCapacity(tx, context.auth.uid, existingLicenseSnap);
      if (existingLicenseSnap.exists && existingLicense.email &&
          String(existingLicense.email).toLowerCase() !== email) {
        throw new functions.https.HttpsError("permission-denied", "ဤ Firebase အကောင့်သည် အခြား Gmail ဆိုင်အကောင့်နှင့် ချိတ်ထားပြီးဖြစ်သည်။");
      }
      tx.set(licenseRef, {
        uid: context.auth.uid, email, secondEmail: String(currentInvite.secondEmail || ""),
        primaryOwnerVerified: true, primaryOwnerVerifiedAt: admin.firestore.FieldValue.serverTimestamp(),
        secondaryOwnerVerified: false,
        shopName: currentInvite.shopName, industryType: currentInvite.industryType,
        status: "active", plan: "owner-managed", expiresAt: currentInvite.expiresAt,
        provisionedBy: currentInvite.invitedBy, provisionedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      tx.update(inviteRef, { status: "claimed", claimedUid: context.auth.uid, claimedAt: admin.firestore.FieldValue.serverTimestamp() });
      if (currentInvite.secondEmail) {
        const secondaryRef = db.collection("pendingOwnerInvites").doc(String(currentInvite.secondEmail).toLowerCase());
        tx.set(secondaryRef, {shopId:context.auth.uid,status:"pending-secondary",secondaryOwner:true,primaryEmail:email,updatedAt:admin.firestore.FieldValue.serverTimestamp()},{merge:true});
      }
    });
    await setShopOwnerClaims(context.auth.uid);
    await db.collection("platformAuditLogs").add({
      action: "shop_owner_email_verified_and_activated", targetUid: context.auth.uid, targetEmail: email,
      actor: "google-sign-in", createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return { ok: true, status: "active", shopId: context.auth.uid, role: "owner" };
  }
  const [licenseSnap, betaSnap] = await Promise.all([
    db.collection("licenses").doc(context.auth.uid).get(),
    db.collection("freeBetaUsers").doc(context.auth.uid).get()
  ]);
  const license = licenseSnap.data() || {};
  const beta = betaSnap.data() || {};
  if (licenseSnap.exists && license.email === email && license.status === "active" &&
      license.expiresAt && license.expiresAt.toMillis() > Date.now()) {
    await setShopOwnerClaims(context.auth.uid);
    return { ok: true, status: "active", shopId: context.auth.uid, role: "owner" };
  }
  if (betaSnap.exists && beta.email === email && beta.status === "active") {
    await setShopOwnerClaims(context.auth.uid);
    return { ok: true, status: "active", shopId: context.auth.uid, role: "owner" };
  }
  throw new functions.https.HttpsError("permission-denied", "ဤ Gmail ကို Platform Owner က ခွင့်ပြုမထားသေးပါ။");
});

function requireAdmin(context) {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Login လိုအပ်သည်။");
  }
  const callerEmail = String(context.auth.token.email || "").trim().toLowerCase();
  const emailVerified = context.auth.token.email_verified === true;
  if (callerEmail !== OWNER_EMAIL || !emailVerified || context.auth.token.firebase?.sign_in_provider !== "google.com") {
    throw new functions.https.HttpsError("permission-denied", "Admin ခွင့်ပြုချက်မရှိပါ။");
  }
  return callerEmail;
}

exports.provisionShopOwnerAccount = functions.https.onCall(async (data, context) => {
  const actor = requireAdmin(context);
  const email = String(data.email || "").trim().toLowerCase();
  const shopName = String(data.shopName || "").trim().slice(0, 100);
  const password = String(data.password || "");
  const plan = String(data.plan || "30-days");
  const durations = { "trial-5-days": 5, "30-days": 30, "90-days": 90, "180-days": 180, "365-days": 365 };
  const days = durations[plan];
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email === OWNER_EMAIL) {
    throw new functions.https.HttpsError("invalid-argument", "ဆိုင်ရှင် Gmail လိပ်စာ မမှန်ပါ။");
  }
  if (shopName.length < 2) throw new functions.https.HttpsError("invalid-argument", "ဆိုင်အမည် အနည်းဆုံး ၂ လုံးထည့်ပါ။");
  if (password.length < 8 || password.length > 128) throw new functions.https.HttpsError("invalid-argument", "Password သည် ၈ လုံးမှ ၁၂၈ လုံးအတွင်း ဖြစ်ရမည်။");
  if (!days) throw new functions.https.HttpsError("invalid-argument", "Package မမှန်ပါ။");

  let target = null, created = false;
  try {
    target = await admin.auth().getUserByEmail(email);
  } catch (err) {
    if (err.code !== "auth/user-not-found") throw err;
  }
  if (target && (target.uid === context.auth.uid || target.customClaims?.platformAdmin === true ||
      target.customClaims?.shopId || target.disabled)) {
    throw new functions.https.HttpsError("permission-denied", "ဤ Gmail ကို ဆိုင်ရှင်အကောင့်အဖြစ် မသတ်မှတ်နိုင်ပါ။");
  }
  if (target) {
    const member = await db.collection("shopMembers").doc(target.uid).get();
    if (member.exists) throw new functions.https.HttpsError("failed-precondition", "ဤ Gmail သည် ဝန်ထမ်းအကောင့်ဖြစ်နေသည်။");
    const oldLicense = await db.collection("licenses").doc(target.uid).get();
    if (oldLicense.exists && String(oldLicense.data()?.email || "").toLowerCase() !== email) {
      throw new functions.https.HttpsError("failed-precondition", "ဤအကောင့်တွင် အခြား Gmail နှင့် ချိတ်ထားသော License ရှိနေသည်။");
    }
  } else {
    target = await admin.auth().createUser({ email, password, emailVerified: true, disabled: false });
    created = true;
  }

  const licenseRef = db.collection("licenses").doc(target.uid);
  const capacityRef = db.collection("platformMeta").doc("shopCapacity");
  const previousLicense = await licenseRef.get();
  const previousData = previousLicense.exists ? previousLicense.data() : null;
  const expiresOn = String(data.expiresOn || "").trim();
  if (expiresOn && !/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) throw new functions.https.HttpsError("invalid-argument", "သက်တမ်းကုန်ရက်ပုံစံ မမှန်ပါ။");
  const expiryDate = expiresOn
    ? new Date(expiresOn + "T23:59:59.999+06:30")
    : new Date(Date.now() + days * 86400000);
  if (!Number.isFinite(expiryDate.getTime()) || expiryDate.getTime() <= Date.now()) {
    throw new functions.https.HttpsError("invalid-argument", "သက်တမ်းကုန်မည့်ရက်သည် ယနေ့ထက် နောက်ကျရမည်။");
  }
  const expiresAt = admin.firestore.Timestamp.fromDate(expiryDate);
  try {
    await db.runTransaction(async tx => {
      const [capSnap, activeSnap, currentSnap] = await Promise.all([
        tx.get(capacityRef),
        tx.get(db.collection("licenses").where("status", "==", "active")),
        tx.get(licenseRef)
      ]);
      const active = activeSnap.docs.filter(doc => {
        const item = doc.data() || {};
        return doc.id !== context.auth.uid && item.expiresAt &&
          typeof item.expiresAt.toMillis === "function" && item.expiresAt.toMillis() > Date.now();
      });
      const alreadyActive = active.some(doc => doc.id === target.uid);
      if (!alreadyActive && active.length >= MAX_ACTIVE_SHOPS) {
        throw new functions.https.HttpsError("resource-exhausted", "ခွင့်ပြုထားသော ဆိုင်အကောင့်အရေအတွက် ပြည့်နေပါပြီ။");
      }
      tx.set(capacityRef, {
        activeShopCount: active.length + (alreadyActive ? 0 : 1),
        limit: MAX_ACTIVE_SHOPS,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        lastActivatedUid: target.uid
      }, { merge: true });
      const old = currentSnap.data() || {};
      tx.set(licenseRef, {
        uid: target.uid, email, shopName, status: "active", plan,
        expiresAt, trial: plan === "trial-5-days",
        createdAt: old.createdAt || admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        grantedBy: actor, credentialManagedBy: "platform-owner"
      }, { merge: true });
    });
    if (!created) await admin.auth().updateUser(target.uid, { password, emailVerified: true, disabled: false });
    await setShopOwnerClaims(target.uid);
  } catch (err) {
    if (created) await admin.auth().deleteUser(target.uid).catch(() => {});
    if (previousData) await licenseRef.set(previousData);
    else await licenseRef.delete().catch(() => {});
    throw err;
  }

  await db.collection("platformAuditLogs").add({
    action: created ? "shop_owner_account_created" : "shop_owner_password_reset_by_platform_owner",
    targetUid: target.uid, targetEmail: email, shopName, plan, days,
    actor, createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return {
    ok: true, uid: target.uid, email, shopName, plan, days,
    expiresAt: expiresAt.toDate().toISOString(),
    emailVerified: target.emailVerified === true,
    created,
    passwordSetByPlatformOwner: true
  };
});

async function requireActiveShop(context) {
  if (!context.auth) throw new functions.https.HttpsError("unauthenticated", "Login လိုအပ်သည်။");
  const uid = context.auth.uid;
  const email = String(context.auth.token.email || "").trim().toLowerCase();
  // Platform Owner has a separate, license-exempt workspace.
  if (email === OWNER_EMAIL && context.auth.token.email_verified === true) return uid;
  const shopId = String(context.auth.token.shopId || uid).trim();
  if (shopId !== uid) {
    const member = await db.collection("shopMembers").doc(uid).get();
    if (!member.exists || member.data().shopId !== shopId || member.data().role !== "owner" || member.data().status !== "active") {
      throw new functions.https.HttpsError("permission-denied", "ဆိုင်ပူးတွဲရှင်အခွင့်အရေး မရှိပါ။");
    }
  }
  const snap = await db.collection("licenses").doc(shopId).get();
  const license = snap.data() || {};
  if (!snap.exists || license.status !== "active" || !license.expiresAt ||
      license.expiresAt.toMillis() <= Date.now()) {
    throw new functions.https.HttpsError("permission-denied", "ဆိုင်သက်တမ်းကုန်နေပါသည်။ Platform Owner ထံ သက်တမ်းတိုးရန် ဆက်သွယ်ပါ။");
  }
  return shopId;
}

exports.inviteSecondaryShopOwner = functions.https.onCall(async () => {
  throw new functions.https.HttpsError("failed-precondition",
    "ဒုတိယဆိုင်ရှင် Gmail ကို Platform Owner က ဆိုင်အသစ်ဖန်တီးချိန်တွင်သာ Verify / ခွင့်ပြုနိုင်ပါသည်။");
});

exports.claimSecondaryShopOwnerInvite = functions.https.onCall(async () => {
  throw new functions.https.HttpsError("failed-precondition",
    "ဒုတိယဆိုင်ရှင် Gmail သည် Platform Owner ခွင့်ပြုထားသော ဆိုင်ရှင်ဖိတ်ကြားချက်မှသာ ဝင်ရောက်နိုင်ပါသည်။");
});

exports.claimShopDevice = functions.https.onCall(async (data, context) => {
  const uid = await requireActiveShop(context);
  const deviceId = String(data.deviceId || "").trim();
  const label = String(data.label || "Device").slice(0, 110);
  if (!/^akd_[a-zA-Z0-9_-]{8,100}$/.test(deviceId)) {
    throw new functions.https.HttpsError("invalid-argument", "Device ID မမှန်ပါ။");
  }
  const devices = db.collection("users").doc(uid).collection("devices");
  const ref = devices.doc(deviceId);
  return db.runTransaction(async tx => {
    const [ownSnap, allSnap] = await Promise.all([tx.get(ref), tx.get(devices)]);
    if (!ownSnap.exists && allSnap.size >= 5) {
      throw new functions.https.HttpsError("resource-exhausted", "ဖုန်း ၅ လုံး ပြည့်နေပါသည်။ Owner က စက်ဟောင်းကို အရင်ဖြုတ်ပါ။");
    }
    tx.set(ref, {
      deviceId, label, createdAt: ownSnap.exists ? ownSnap.data().createdAt : admin.firestore.FieldValue.serverTimestamp(),
      lastSeenAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    return { ok: true, count: ownSnap.exists ? allSnap.size : allSnap.size + 1, limit: 5 };
  });
});

exports.listShopDevices = functions.https.onCall(async (data, context) => {
  const uid = await requireActiveShop(context);
  const snap = await db.collection("users").doc(uid).collection("devices").orderBy("lastSeenAt", "desc").limit(5).get();
  return { devices: snap.docs.map(doc => {
    const x = doc.data();
    return { deviceId: doc.id, label: x.label || "Device",
      lastSeen: x.lastSeenAt && x.lastSeenAt.toDate ? x.lastSeenAt.toDate().toISOString() : "" };
  }) };
});

exports.revokeShopDevice = functions.https.onCall(async (data, context) => {
  const uid = await requireActiveShop(context);
  const deviceId = String(data.deviceId || "").trim();
  if (!/^akd_[a-zA-Z0-9_-]{8,100}$/.test(deviceId)) {
    throw new functions.https.HttpsError("invalid-argument", "Device ID မမှန်ပါ။");
  }
  await db.collection("users").doc(uid).collection("devices").doc(deviceId).delete();
  return { ok: true };
});


// Automatically publish only the shop's public-facing profile from its private app data.
// Sales, stock, cost, customers, debts, and address are never copied to the public directory.
exports.syncPublicShopProfile = functions.https.onCall(async (data, context) => {
  const uid = await requireActiveShop(context);
  const appSnap = await db.collection("users").doc(uid).collection("private").doc("appData").get();
  if (!appSnap.exists || !appSnap.data().data) {
    throw new functions.https.HttpsError("failed-precondition", "ဆိုင်ဒေတာ မတွေ့ပါ။");
  }
  const shop = appSnap.data().data.shop || {};
  const shopName = String(shop.name || "").trim().slice(0, 90);
  if (shopName.length < 2) {
    throw new functions.https.HttpsError("failed-precondition", "ဆိုင်အမည်ကို အရင်သတ်မှတ်ပါ။");
  }
  const city = String(shop.city || "").trim().slice(0, 80);
  const township = String(shop.township || "").trim().slice(0, 80);
  const logo = String(shop.logo || "").trim();
  const safeLogo = /^https:\/\//i.test(logo) ? logo.slice(0, 1000) : "";
  await db.collection("publicShops").doc(uid).set({
    ownerUid: uid, shopName, category: "အထွေထွေ",
    city, township, logo: safeLogo,
    about: "AK Sale Software အသုံးပြုသော ဆိုင်",
    status: "approved", autoListed: true,
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  }, { merge: true });
  return { ok: true, shopName };
});

exports.listPendingShopProfiles = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const snap = await db.collection("publicShopSubmissions").where("status","==","pending").limit(100).get();
  return { shops: snap.docs.map(doc => { const x=doc.data(); return {
    ownerUid:doc.id, shopName:x.shopName||"", category:x.category||"အခြား",
    city:x.city||"", township:x.township||"", phone:x.phone||"", link:x.link||"", about:x.about||""
  }; }) };
});

exports.reviewShopProfile = functions.https.onCall(async (data, context) => {
  const reviewer = requireAdmin(context);
  const ownerUid = String(data.ownerUid||"").trim();
  const decision = String(data.decision||"");
  if (!ownerUid || ownerUid.length > 128 || !["approved","rejected"].includes(decision)) {
    throw new functions.https.HttpsError("invalid-argument","ဆိုင်အချက်အလက် မမှန်ပါ။");
  }
  const submissionRef = db.collection("publicShopSubmissions").doc(ownerUid);
  const publicRef = db.collection("publicShops").doc(ownerUid);
  await db.runTransaction(async tx => {
    const snap = await tx.get(submissionRef);
    if (!snap.exists || snap.data().status !== "pending") {
      throw new functions.https.HttpsError("failed-precondition","Pending ဆိုင်စာရင်း မတွေ့ပါ။");
    }
    const x=snap.data();
    tx.update(submissionRef,{status:decision,reviewedBy:reviewer,reviewedAt:admin.firestore.FieldValue.serverTimestamp()});
    if (decision === "approved") tx.set(publicRef,{
      ownerUid, shopName:x.shopName, category:x.category||"အခြား", city:x.city||"",
      township:x.township||"", phone:x.phone||"", link:x.link||"", about:x.about||"",
      status:"approved", updatedAt:admin.firestore.FieldValue.serverTimestamp()
    });
    else tx.delete(publicRef);
  });
  return {ok:true,status:decision};
});

exports.listPendingAds = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const snap = await db.collection("sponsoredAds").where("status", "==", "pending").limit(100).get();
  return { ads: snap.docs.map(doc => { const x=doc.data(); return {
    id:doc.id, ownerUid:x.ownerUid||"", email:x.email||"", shopName:x.shopName||"",
    title:x.title||"", text:x.text||"", url:x.url||""
  }; }) };
});

exports.reviewSponsoredAd = functions.https.onCall(async (data, context) => {
  const reviewer = requireAdmin(context);
  const adId = String(data.adId || "").trim();
  const decision = String(data.decision || "");
  if (!adId || adId.length > 150 || !["approved","rejected"].includes(decision)) {
    throw new functions.https.HttpsError("invalid-argument", "ကြော်ငြာအချက်အလက် မမှန်ပါ။");
  }
  const ref = db.collection("sponsoredAds").doc(adId);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().status !== "pending") {
      throw new functions.https.HttpsError("failed-precondition", "Pending ကြော်ငြာ မတွေ့ပါ။");
    }
    tx.update(ref, { status:decision, reviewedBy:reviewer,
      reviewedAt:admin.firestore.FieldValue.serverTimestamp() });
  });
  return { ok:true, status:decision };
});

// Fixed single KBZPay receiving account. Destination changes require a code review.
function normalizePaymentReference(value) {
  return String(value || "").trim().replace(/\s+/g, "").toUpperCase();
}

// Platform owner confirmed this KBZPay receiving account.
const AK_KPAY_ACCOUNT = Object.freeze({
  enabled: true,
  method: "KBZPay",
  bankName: "KBZPay",
  accountName: "NiNiWin",
  accountNumber: "09774033661",
  instructions: "KBZPay သို့ ငွေလွှဲပြီး Transaction ID ကို ထည့်ပါ။ Owner က KBZPay ထဲတွင် ငွေဝင်မှုကို စစ်ဆေးပြီးမှ အတည်ပြုမည်။ Screenshot တစ်ခုတည်းဖြင့် အတည်မပြုပါ။"
});

exports.createPaymentRequest = functions.https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError("unauthenticated", "Login လိုအပ်သည်။");
  const uid = context.auth.uid;
  const email = String(context.auth.token.email || "").trim().toLowerCase();
  const days = Number(data.days);
  const amount = Number(data.amount);
  const method = String(data.method || "");
  const reference = String(data.reference || "").trim();
  const normalizedReference = normalizePaymentReference(reference);
  const screenshotUrl = String(data.screenshotUrl || "");
  const expectedAmounts = { 30: 30000, 90: 90000, 180: 180000, 365: 360000 };
  if (!Object.prototype.hasOwnProperty.call(expectedAmounts, days) ||
      amount !== expectedAmounts[days] || method !== "KBZPay" ||
      normalizedReference.length < 3 || normalizedReference.length > 100 ||
      !screenshotUrl || screenshotUrl.length > 2000) {
    throw new functions.https.HttpsError("invalid-argument", "Payment request အချက်အလက် မမှန်ပါ။");
  }
  if (!screenshotUrl.startsWith("https://firebasestorage.googleapis.com/") ||
      !screenshotUrl.includes(encodeURIComponent("paymentProofs/" + uid + "/"))) {
    throw new functions.https.HttpsError("invalid-argument", "Payment screenshot path မမှန်ပါ။");
  }
  const referenceKey = crypto.createHash("sha256")
    .update("KBZPay:" + normalizedReference)
    .digest("hex");
  const referenceRef = db.collection("paymentReferences").doc(referenceKey);
  const requestRef = db.collection("paymentRequests").doc();
  const settings = AK_KPAY_ACCOUNT;
  if (!settings.enabled || settings.method !== method) {
    throw new functions.https.HttpsError("failed-precondition", "KBZPay လက်ခံမှုကို ယာယီပိတ်ထားသည်။");
  }
  await db.runTransaction(async tx => {
    const referenceSnap = await tx.get(referenceRef);
    if (referenceSnap.exists) {
      throw new functions.https.HttpsError("already-exists", "ဤ KBZPay Transaction ID ကို ယခင်က တင်ပြပြီးဖြစ်သည်။");
    }
    tx.create(referenceRef, {
      referenceHash: referenceKey, paymentRequestId: requestRef.id, uid,
      method: "KBZPay", amount, days, status: "pending",
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    tx.create(requestRef, {
      uid, email, days, amount, method, bankName: settings.bankName,
      reference, screenshotUrl, status: "pending",
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
  });
  return { ok: true, requestId: requestRef.id };
});

exports.getPaymentAccountSettings = functions.https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError("unauthenticated", "Login လိုအပ်သည်။");
  return AK_KPAY_ACCOUNT;
});

// Only the verified platform Owner may request settings refresh.
// Client-supplied destination details are deliberately ignored.
exports.setPaymentAccountSettings = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  return { ok: true, ...AK_KPAY_ACCOUNT };
});
exports.listPendingPayments = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const snap = await db.collection("paymentRequests")
    .where("status", "==", "pending")
    .orderBy("createdAt", "desc")
    .limit(100)
    .get();
  return {
    requests: snap.docs.map(doc => {
      const x = doc.data();
      return {
        id: doc.id,
        uid: x.uid || "",
        email: x.email || "",
        days: Number(x.days || 0),
        reference: String(x.reference || ""),
        method: String(x.method || ""),
        amount: Number(x.amount || 0),
        screenshotUrl: String(x.screenshotUrl || ""),
        bankName: String(x.bankName || ""),
        status: String(x.status || ""),
        createdAt: x.createdAt && x.createdAt.toDate
          ? x.createdAt.toDate().toISOString()
          : ""
      };
    })
  };
});



// Owner-only customer account controls. Every Gmail other than the fixed verified
// platform owner is a customer; client role labels never grant platform privileges.
exports.listPlatformUsers = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const pageToken = String(data.pageToken || "").trim() || undefined;
  const page = await admin.auth().listUsers(100, pageToken);
  const refs = page.users.map(u => db.collection("licenses").doc(u.uid));
  const licenseSnaps = refs.length ? await db.getAll(...refs) : [];
  const byUid = new Map(licenseSnaps.map(s => [s.id, s.exists ? s.data() : {}]));
  return {
    users: page.users.map(u => {
      const license = byUid.get(u.uid) || {};
      return {
        uid: u.uid, email: u.email || "", shopName: String(license.shopName || ""), emailVerified: !!u.emailVerified,
        disabled: !!u.disabled, status: String(license.status || "pending_payment"),
        plan: String(license.plan || ""), expiresAt: license.expiresAt && license.expiresAt.toDate
          ? license.expiresAt.toDate().toISOString() : ""
      };
    }).filter(u => u.email.toLowerCase() !== OWNER_EMAIL),
    nextPageToken: page.pageToken || ""
  };
});

// A customer asks for access after registering. Payment is handled outside the app;
// this callable only records the request and never grants POS access.
exports.requestSubscriptionAccess = functions.https.onCall(async (data, context) => {
  if (!context.auth || context.auth.token.email_verified !== true ||
      context.auth.token.firebase?.sign_in_provider !== "google.com") {
    throw new functions.https.HttpsError("unauthenticated", "Gmail ဖြင့် Login ဝင်ပြီး Email အတည်ပြုပါ။");
  }
  const uid = context.auth.uid;
  const email = String(context.auth.token.email || "").trim().toLowerCase();
  if (!email || email === OWNER_EMAIL) {
    throw new functions.https.HttpsError("permission-denied", "ဤအကောင့်အတွက် Customer Access Request မလိုအပ်ပါ။");
  }
  const ref = db.collection("licenses").doc(uid);
  const snap = await ref.get();
  const license = snap.data() || {};
  if (license.status === "suspended") {
    throw new functions.https.HttpsError("permission-denied", "ဤအကောင့်ကို Owner က ရပ်ဆိုင်းထားသည်။ Owner ထံ ဆက်သွယ်ပါ။");
  }
  if (license.status === "active" && license.expiresAt &&
      typeof license.expiresAt.toMillis === "function" && license.expiresAt.toMillis() > Date.now()) {
    return { ok: true, status: "active", message: "အသုံးပြုခွင့် ရှိပြီးဖြစ်သည်။" };
  }
  await ref.set({
    uid, email, status: "pending_payment", plan: "awaiting-owner-approval",
    accessRequestedAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  }, { merge: true });
  await db.collection("platformAuditLogs").add({
    action: "subscription_access_requested", targetUid: uid, targetEmail: email,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, status: "pending_payment", message: "Owner အတည်ပြုရန် တောင်းဆိုချက် ပို့ပြီးပါပြီ။" };
});

// Manual subscription activation: the Platform Owner verifies external payment
// independently, then grants a fixed duration from the Owner Dashboard.
exports.grantSubscription = functions.https.onCall(async (data, context) => {
  const actor = requireAdmin(context);
  const uid = String(data.uid || "").trim();
  const days = Number(data.days);
  if (!uid || uid.length > 128 || ![30, 90, 180, 365].includes(days)) {
    throw new functions.https.HttpsError("invalid-argument", "Customer အကောင့် သို့မဟုတ် သက်တမ်းကာလ မမှန်ပါ။");
  }
  if (uid === context.auth.uid) {
    throw new functions.https.HttpsError("permission-denied", "Platform Owner ကို Customer License မပေးနိုင်ပါ။");
  }
  const user = await admin.auth().getUser(uid);
  const email = String(user.email || "").trim().toLowerCase();
  if (!email || email === OWNER_EMAIL || !user.emailVerified || user.disabled) {
    throw new functions.https.HttpsError("failed-precondition", "Customer Gmail အတည်ပြုထားပြီး အကောင့်ဖွင့်ထားရန် လိုအပ်သည်။");
  }
  const ref = db.collection("licenses").doc(uid);
  const result = await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const old = snap.data() || {};
    await enforceCustomerShopCapacity(tx, uid, snap);
    const oldExpiry = old.expiresAt && typeof old.expiresAt.toMillis === "function"
      ? old.expiresAt.toMillis() : 0;
    const expiresAt = admin.firestore.Timestamp.fromMillis(Math.max(Date.now(), oldExpiry) + days * 86400000);
    tx.set(ref, {
      uid, email, status: "active", plan: days + "-days",
      expiresAt, grantedBy: actor, grantedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    return expiresAt;
  });
  await db.collection("platformAuditLogs").add({
    action: "subscription_manually_granted", targetUid: uid, targetEmail: email,
    days, expiresAt: result, actor,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, uid, email, days, expiresAt: result.toDate().toISOString() };
});

exports.setPlatformUserAccess = functions.https.onCall(async (data, context) => {
  const actor = requireAdmin(context);
  const uid = String(data.uid || "").trim();
  const action = String(data.action || "").trim();
  if (!uid || uid.length > 128 || !["suspend", "reactivate"].includes(action)) {
    throw new functions.https.HttpsError("invalid-argument", "အသုံးပြုသူ သို့မဟုတ် လုပ်ဆောင်ချက် မမှန်ပါ။");
  }
  if (uid === context.auth.uid) {
    throw new functions.https.HttpsError("permission-denied", "Owner အကောင့်ကို ဒီနေရာမှ ပိတ်၍မရပါ။");
  }

  try {
    let target;
    try {
      target = await admin.auth().getUser(uid);
    } catch (error) {
      if (error && error.code === "auth/user-not-found") {
        throw new functions.https.HttpsError("not-found", "ဤဆိုင်ရှင်၏ Firebase Authentication အကောင့်ကို မတွေ့ပါ။");
      }
      throw error;
    }
    if (String(target.email || "").trim().toLowerCase() === OWNER_EMAIL ||
        target.customClaims?.platformAdmin === true) {
      throw new functions.https.HttpsError("permission-denied", "ဤအကောင့်ကို Customer အဖြစ် မစီမံနိုင်ပါ။");
    }

    const licenseRef = db.collection("licenses").doc(uid);
    await db.runTransaction(async tx => {
      const snap = await tx.get(licenseRef);
      if (action === "suspend") {
        if (!snap.exists) {
          throw new functions.https.HttpsError("not-found", "ဤဆိုင်အတွက် License စာရင်း မတွေ့ပါ။");
        }
        tx.update(licenseRef, {
          status: "suspended",
          suspendedAt: admin.firestore.FieldValue.serverTimestamp(),
          suspendedBy: actor,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      } else {
        const license = snap.data() || {};
        const expiry = license.expiresAt;
        if (!snap.exists || !expiry || typeof expiry.toMillis !== "function" || expiry.toMillis() <= Date.now()) {
          throw new functions.https.HttpsError("failed-precondition", "Subscription သက်တမ်းကုန်နေသည်။ သက်တမ်းတိုးပြီးမှ ပြန်ဖွင့်ပါ။");
        }
        await enforceCustomerShopCapacity(tx, uid, snap);
        tx.update(licenseRef, {
          status: "active",
          reactivatedAt: admin.firestore.FieldValue.serverTimestamp(),
          reactivatedBy: actor,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    });

    // Keep Firebase Authentication access in sync with the license status.
    await admin.auth().updateUser(uid, { disabled: action === "suspend" });

    await db.collection("platformAuditLogs").add({
      action: action === "suspend" ? "customer_suspended" : "customer_reactivated",
      targetUid: uid, targetEmail: target.email || "", actor,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return { ok: true, uid, action };
  } catch (error) {
    if (error instanceof functions.https.HttpsError) throw error;
    console.error("setPlatformUserAccess failed", {
      uid, action, code: error && error.code ? String(error.code) : "",
      message: error && error.message ? String(error.message) : String(error)
    });
    throw new functions.https.HttpsError(
      "internal",
      action === "suspend"
        ? "ဆိုင်အကောင့်ပိတ်ရာတွင် Server အမှားဖြစ်နေသည်။ Firebase Function Logs ကို စစ်ဆေးရန်လိုသည်။"
        : "ဆိုင်အကောင့်ပြန်ဖွင့်ရာတွင် Server အမှားဖြစ်နေသည်။ Firebase Function Logs ကို စစ်ဆေးရန်လိုသည်။"
    );
  }
});

exports.rejectPaymentRequest = functions.https.onCall(async (data, context) => {
  const actor = requireAdmin(context);
  const requestId = String(data.requestId || "").trim();
  const reason = String(data.reason || "").trim().slice(0, 240);
  if (!requestId || requestId.length > 150) {
    throw new functions.https.HttpsError("invalid-argument", "Payment request ID မမှန်ပါ။");
  }
  const requestRef = db.collection("paymentRequests").doc(requestId);
  await db.runTransaction(async tx => {
    const snap = await tx.get(requestRef);
    if (!snap.exists || snap.data().status !== "pending") {
      throw new functions.https.HttpsError("failed-precondition", "Pending တောင်းဆိုချက် မတွေ့ပါ။");
    }
    const payment = snap.data();
    const referenceKey = crypto.createHash("sha256")
      .update("KBZPay:" + normalizePaymentReference(payment.reference))
      .digest("hex");
    const referenceRef = db.collection("paymentReferences").doc(referenceKey);
    const referenceSnap = await tx.get(referenceRef);
    tx.update(requestRef, {
      status: "rejected", rejectionReason: reason, reviewedBy: actor,
      reviewedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    if (referenceSnap.exists && referenceSnap.data().paymentRequestId === requestId &&
        referenceSnap.data().status === "pending") {
      tx.update(referenceRef, { status: "rejected", reviewedBy: actor,
        reviewedAt: admin.firestore.FieldValue.serverTimestamp() });
    }
  });
  await db.collection("platformAuditLogs").add({
    action: "payment_rejected", requestId, reason, actor,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, status: "rejected" };
});

exports.approveSubscription = functions.https.onCall(async (data, context) => {
  const callerEmail = requireAdmin(context);
  const requestId = String(data.requestId || "").trim();
  if (!requestId || requestId.length > 150) {
    throw new functions.https.HttpsError("invalid-argument", "Payment request ID မမှန်ပါ။");
  }

  const requestRef = db.collection("paymentRequests").doc(requestId);
  const result = await db.runTransaction(async tx => {
    const requestSnap = await tx.get(requestRef);
    if (!requestSnap.exists) {
      throw new functions.https.HttpsError("not-found", "ငွေပေးချေမှုတောင်းဆိုချက် မတွေ့ပါ။");
    }
    const payment = requestSnap.data();
    const uid = String(payment.uid || "");
    const days = Number(payment.days);
    const reference = String(payment.reference || "").trim();
    const normalizedReference = normalizePaymentReference(reference);
    const expectedAmounts = { 30: 30000, 90: 90000, 180: 180000, 365: 360000 };
    if (payment.status !== "pending") {
      throw new functions.https.HttpsError("failed-precondition", "ဤတောင်းဆိုချက်ကို ယခင်က စီမံပြီးပါပြီ။");
    }
    if (!uid || !Object.prototype.hasOwnProperty.call(expectedAmounts, days) || normalizedReference.length < 3 || Number(payment.amount) !== expectedAmounts[days] || String(payment.method || "") !== "KBZPay" || String(payment.bankName || "") !== "KBZPay") {
      throw new functions.https.HttpsError("failed-precondition", "Payment request data / package amount မမှန်ပါ။");
    }

    // A KBZPay transaction reference can only be used once, even if a user
    // submits multiple payment requests with the same reference.
    const referenceKey = crypto.createHash("sha256")
      .update("KBZPay:" + normalizedReference)
      .digest("hex");
    const referenceRef = db.collection("paymentReferences").doc(referenceKey);
    const referenceSnap = await tx.get(referenceRef);
    if (referenceSnap.exists &&
        (referenceSnap.data().paymentRequestId !== requestId || referenceSnap.data().status !== "pending")) {
      throw new functions.https.HttpsError("already-exists", "ဤ KBZPay Transaction ID ကို ယခင်က အသုံးပြုပြီးပါပြီ။");
    }

    const licenseRef = db.collection("licenses").doc(uid);
    const licenseSnap = await tx.get(licenseRef);
    await enforceCustomerShopCapacity(tx, uid, licenseSnap);
    const now = Date.now();
    const currentExpiry = licenseSnap.exists && licenseSnap.data().expiresAt
      ? licenseSnap.data().expiresAt.toMillis()
      : now;
    const nextExpiry = admin.firestore.Timestamp.fromMillis(
      Math.max(now, currentExpiry) + days * 86400000
    );
    if (referenceSnap.exists) {
      tx.update(referenceRef, {
        status: "approved", approvedBy: callerEmail,
        approvedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    } else {
      tx.create(referenceRef, {
        referenceHash: referenceKey,
        paymentRequestId: requestId,
        uid,
        method: "KBZPay",
        amount: Number(payment.amount),
        days,
        status: "approved",
        approvedBy: callerEmail,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }
    tx.set(licenseRef, {
      uid,
      email: payment.email || "",
      status: "active",
      plan: days + "-days",
      expiresAt: nextExpiry,
      lastPaymentReference: reference,
      lastPaymentRequestId: requestId,
      lastApprovedBy: callerEmail,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    tx.update(requestRef, {
      status: "approved",
      approvedBy: callerEmail,
      approvedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return { uid, expiresAt: nextExpiry };
  });

  return { uid: result.uid, expiresAt: result.expiresAt.toDate().toISOString() };
});

// Shop staff identity and role administration.
// Staff must already have registered with Firebase Authentication.
// This establishes trusted server-side roles; access to the monolithic appData
// document remains owner-only until the data model is split by permission.
const SHOP_STAFF_ROLES = ["manager", "cashier", "employee"];

exports.assignShopStaffRole = functions.https.onCall(async (data, context) => {
  const ownerUid = await requireActiveShop(context);
  const email = String(data.email || "").trim().toLowerCase();
  const role = String(data.role || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !SHOP_STAFF_ROLES.includes(role)) {
    throw new functions.https.HttpsError("invalid-argument", "ဝန်ထမ်း Gmail သို့မဟုတ် ရာထူး မမှန်ပါ။");
  }
  if (email === OWNER_EMAIL) {
    throw new functions.https.HttpsError("permission-denied", "CEO အကောင့်ကို ဆိုင်ဝန်ထမ်းအဖြစ် မသတ်မှတ်နိုင်ပါ။");
  }
  let staff;
  try {
    staff = await admin.auth().getUserByEmail(email);
  } catch (err) {
    if (err.code === "auth/user-not-found") {
      throw new functions.https.HttpsError("not-found", "ဝန်ထမ်းသည် Gmail ဖြင့် အရင် Account ဖွင့်ထားရန် လိုအပ်သည်။");
    }
    throw err;
  }
  if (!staff.emailVerified) {
    throw new functions.https.HttpsError("failed-precondition", "ဝန်ထမ်းသည် Gmail ကို အရင် Email အတည်ပြုထားရန် လိုအပ်သည်။");
  }
  if (staff.uid === ownerUid || staff.customClaims?.platformAdmin === true) {
    throw new functions.https.HttpsError("permission-denied", "ဤအကောင့်ကို ဝန်ထမ်းအဖြစ် သတ်မှတ်ခွင့်မရှိပါ။");
  }
  const existingShop = staff.customClaims?.shopId;
  if (existingShop && existingShop !== ownerUid) {
    throw new functions.https.HttpsError("already-exists", "ဤ Gmail ကို အခြားဆိုင်တွင် ချိတ်ဆက်ထားပြီးဖြစ်သည်။");
  }
  // Each shop supports one owner plus up to three staff accounts.
  const memberRef = db.collection("shopMembers").doc(staff.uid);
  const membershipControlRef = db.collection("shops").doc(ownerUid).collection("controls").doc("staff");
  await db.runTransaction(async tx => {
    const membersQuery = db.collection("shopMembers").where("shopId", "==", ownerUid);
    const [controlSnap, membersSnap, memberSnap] = await Promise.all([
      tx.get(membershipControlRef), tx.get(membersQuery), tx.get(memberRef)
    ]);
    if (memberSnap.exists && memberSnap.data().shopId !== ownerUid) {
      throw new functions.https.HttpsError("already-exists", "ဤ Gmail ကို အခြားဆိုင်တွင် ချိတ်ဆက်ထားပြီးဖြစ်သည်။");
    }
    const alreadyMember = memberSnap.exists && memberSnap.data().shopId === ownerUid;
    if (!alreadyMember && membersSnap.size >= 3) {
      throw new functions.https.HttpsError("resource-exhausted", "ဆိုင်တစ်ဆိုင်လျှင် ဝန်ထမ်း ၃ ဦးအထိသာ ခွင့်ပြုထားသည်။");
    }
    tx.set(membershipControlRef, {
      staffCount: membersSnap.size,
      staffLimit: 3,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    tx.set(memberRef, {
      uid: staff.uid, shopId: ownerUid, email, role,
      status: "active",
      merchantStaff: false,
      approvedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedBy: ownerUid
    }, { merge: true });
  });
  const claims = { ...(staff.customClaims || {}), shopId: ownerUid, shopRole: role };
  await admin.auth().setCustomUserClaims(staff.uid, claims);
  await db.collection("users").doc(ownerUid).collection("auditLogs").add({
    action: "staff_role_assigned", targetUid: staff.uid, email, role,
    actorUid: ownerUid, createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, uid: staff.uid, email, role };
});

// One-time merchant invite codes: owner creates a role-bound code, staff claims it
// after signing in with their own verified Gmail. Codes expire after 24 hours.
exports.createShopInviteCode = functions.https.onCall(async (data, context) => {
  const ownerUid = await requireActiveShop(context);
  const role = String(data.role || "").trim().toLowerCase();
  const email = String(data.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new functions.https.HttpsError("invalid-argument", "ဝန်ထမ်း၏ Google Gmail မမှန်ပါ။");
  }
  const owner = await admin.auth().getUser(ownerUid);
  if (email === String(owner.email || "").trim().toLowerCase()) {
    throw new functions.https.HttpsError("invalid-argument", "ဆိုင်ရှင် Gmail ကို ဝန်ထမ်းအဖြစ် မဖိတ်နိုင်ပါ။");
  }
  if (!SHOP_STAFF_ROLES.includes(role)) {
    throw new functions.https.HttpsError("invalid-argument", "ဝန်ထမ်းရာထူး မမှန်ပါ။");
  }
  const members = await db.collection("shopMembers").where("shopId", "==", ownerUid).get();
  const memberRows = members.docs.map(doc => ({uid:doc.id,...doc.data()}));
  const activeMembers = memberRows.filter(member => member.status === "active" && ["manager","cashier","employee"].includes(member.role));
  if (memberRows.some(member => String(member.email || "").trim().toLowerCase() === email &&
      member.status === "active" && member.role === "owner")) {
    throw new functions.https.HttpsError("already-exists", "ဤ Gmail သည် ဆိုင်ရှင်အဖြစ် ရှိပြီးသားဖြစ်သည်။");
  }
  if (memberRows.some(member => String(member.email || "").trim().toLowerCase() === email &&
      member.status === "active" && ["manager","cashier","employee"].includes(member.role) &&
      member.merchantStaff !== true)) {
    throw new functions.https.HttpsError("already-exists", "ဤ Gmail သည် ဝန်ထမ်းအဖြစ် ရှိပြီးသားဖြစ်သည်။");
  }
  const pendingOwnerInvite = await db.collection("pendingOwnerInvites").doc(email).get();
  if (pendingOwnerInvite.exists && ["pending","pending-secondary","claimed","claimed-secondary"].includes(String(pendingOwnerInvite.data()?.status || ""))) {
    throw new functions.https.HttpsError("already-exists", "ဤ Gmail သည် ဆိုင်ရှင်ဖိတ်ကြားချက်နှင့် ချိတ်ထားပြီးဖြစ်သည်။");
  }
  if (role === "manager" && activeMembers.some(member => member.role === "manager")) {
    throw new functions.https.HttpsError("resource-exhausted", "ဤဆိုင်တွင် မန်နေဂျာတစ်ဦး ရှိပြီးဖြစ်သည်။");
  }
  if (activeMembers.length >= 3) {
    throw new functions.https.HttpsError("resource-exhausted", "ဝန်ထမ်း ၃ ဦး ပြည့်နေပါပြီ။");
  }
  const code = crypto.randomBytes(5).toString("hex").toUpperCase();
  const hash = crypto.createHash("sha256").update(code).digest("hex");
  await db.collection("shopInviteCodes").doc(hash).create({
    shopId: ownerUid, role, email, status: "pending",
    expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000),
    createdBy: ownerUid, createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, code, role, expiresInHours: 24 };
});

exports.claimShopInviteCode = functions.https.onCall(async (data, context) => {
  if (!context.auth || context.auth.token.email_verified !== true ||
      context.auth.token.firebase?.sign_in_provider !== "google.com") {
    throw new functions.https.HttpsError("unauthenticated", "Google ဖြင့် Login ဝင်ပြီး အတည်ပြုထားသော Gmail ကိုသာ အသုံးပြုပါ။");
  }
  const code = String(data.code || "").trim().toUpperCase();
  if (!/^[A-F0-9]{10}$/.test(code)) {
    throw new functions.https.HttpsError("invalid-argument", "Merchant Code မမှန်ပါ။");
  }
  const uid = context.auth.uid;
  const email = String(context.auth.token.email || "").trim().toLowerCase();
  if (!email || email === OWNER_EMAIL) {
    throw new functions.https.HttpsError("permission-denied", "ဤ Gmail ကို ဝန်ထမ်းအဖြစ် မချိတ်နိုင်ပါ။");
  }
  const hash = crypto.createHash("sha256").update(code).digest("hex");
  const inviteRef = db.collection("shopInviteCodes").doc(hash);
  const outcome = await db.runTransaction(async tx => {
    const inviteSnap = await tx.get(inviteRef);
    if (!inviteSnap.exists) throw new functions.https.HttpsError("not-found", "Merchant Code မတွေ့ပါ။");
    const invite = inviteSnap.data();
    if (invite.status === "claimed" && invite.claimedBy === uid) {
      const memberSnap = await tx.get(db.collection("shopMembers").doc(uid));
      const member = memberSnap.data() || {};
      if (!memberSnap.exists || member.shopId !== invite.shopId || member.status !== "active" ||
          member.role !== invite.role || member.merchantStaff === true ||
          String(member.email || "").trim().toLowerCase() !== email) {
        throw new functions.https.HttpsError("permission-denied", "ဝန်ထမ်းအဖွဲ့ဝင်အခြေအနေ မမှန်ပါ။");
      }
      return { shopId: member.shopId, role: member.role };
    }
    if (invite.status !== "pending" || !invite.expiresAt || invite.expiresAt.toMillis() <= Date.now()) {
      throw new functions.https.HttpsError("failed-precondition", "Code သက်တမ်းကုန်နေသည် သို့မဟုတ် အသုံးပြုပြီးဖြစ်သည်။");
    }
    if (String(invite.email || "").trim().toLowerCase() !== email) {
      throw new functions.https.HttpsError("permission-denied", "ဤဖိတ်ကြားကုဒ်သည် အခြား Google Gmail အတွက် ဖြစ်သည်။");
    }
    const user = await admin.auth().getUser(uid);
    if (user.customClaims?.platformAdmin === true || (user.customClaims?.shopId && user.customClaims.shopId !== invite.shopId)) {
      throw new functions.https.HttpsError("already-exists", "ဤ Gmail ကို အခြားဆိုင်တွင် ချိတ်ထားပြီးဖြစ်သည်။");
    }
    const membersQuery = db.collection("shopMembers").where("shopId", "==", invite.shopId);
    const memberRef = db.collection("shopMembers").doc(uid);
    const membershipControlRef = db.collection("shops").doc(invite.shopId).collection("controls").doc("staff");
    const ownerInviteRef = db.collection("pendingOwnerInvites").doc(email);
    const licenseRef = db.collection("licenses").doc(uid);
    const [controlSnap, membersSnap, memberSnap, ownerInviteSnap, licenseSnap] = await Promise.all([
      tx.get(membershipControlRef), tx.get(membersQuery), tx.get(memberRef),
      tx.get(ownerInviteRef), tx.get(licenseRef)
    ]);
    if (ownerInviteSnap.exists && ["pending","pending-secondary","claimed","claimed-secondary"].includes(String(ownerInviteSnap.data()?.status || ""))) {
      throw new functions.https.HttpsError("permission-denied", "ဤ Google Gmail သည် ဆိုင်ရှင်ဖိတ်ကြားချက်နှင့် ချိတ်ထားပြီးဖြစ်သည်။");
    }
    if (memberSnap.exists) {
      const existingMember = memberSnap.data() || {};
      if (existingMember.shopId !== invite.shopId) {
        throw new functions.https.HttpsError("already-exists", "ဤ Gmail ကို အခြားဆိုင်တွင် ချိတ်ထားပြီးဖြစ်သည်။");
      }
      if (existingMember.role === "owner") {
        throw new functions.https.HttpsError("permission-denied", "ဆိုင်ရှင် Role ကို ဝန်ထမ်း Role ဖြင့် အစားမထိုးနိုင်ပါ။");
      }
      if (existingMember.status !== "active" || existingMember.merchantStaff !== true ||
          String(existingMember.email || "").trim().toLowerCase() !== email) {
        throw new functions.https.HttpsError("already-exists", "ဤ Gmail သည် အခြား Google ဝန်ထမ်းအကောင့်ဖြင့် ချိတ်ထားပြီးဖြစ်သည်။");
      }
    }
    // Old trial-on-signup records are not shop-owner licenses. Remove only this
    // exact pending self-trial record when the same Gmail is claimed as staff.
    if (licenseSnap.exists) {
      const license = licenseSnap.data() || {};
      if (license.status !== "pending_payment" || license.plan !== "awaiting-owner-approval" ||
          String(license.email || "").trim().toLowerCase() !== email) {
        throw new functions.https.HttpsError("already-exists", "ဤ Gmail တွင် ဆိုင်ရှင် License ရှိနေသောကြောင့် ဝန်ထမ်းအဖြစ် မချိတ်နိုင်ပါ။");
      }
      tx.delete(licenseRef);
    }
    const already = memberSnap.exists;
    const activeStaffCount = membersSnap.docs.filter(doc => {
      const item = doc.data() || {};
      return item.status === "active" && ["manager","cashier","employee"].includes(item.role);
    }).length;
    if (!already && activeStaffCount >= 3) {
      throw new functions.https.HttpsError("resource-exhausted", "ဝန်ထမ်း ၃ ဦး ပြည့်နေပါပြီ။");
    }
    tx.set(membershipControlRef, {
      staffCount: activeStaffCount + (already ? 0 : 1),
      staffLimit: 3,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    tx.update(inviteRef, { status: "claimed", claimedBy: uid, claimedEmail: email, claimedAt: admin.firestore.FieldValue.serverTimestamp() });
    const previousMember = memberSnap.exists ? (memberSnap.data() || {}) : {};
    tx.set(memberRef, {
      uid, shopId: invite.shopId, email, role: invite.role,
      status: "active", merchantStaff: false, canPrint: false,
      createdAt: previousMember.createdAt || admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(), invitedBy: invite.createdBy
    }, { merge: true });
    return { shopId: invite.shopId, role: invite.role };
  });
  const staff = await admin.auth().getUser(uid);
  await admin.auth().setCustomUserClaims(uid, {
    ...(staff.customClaims || {}), shopId: outcome.shopId, shopRole: outcome.role
  });
  await db.collection("users").doc(outcome.shopId).collection("auditLogs").add({
    action: "staff_joined_by_merchant_code", targetUid: uid, email, role: outcome.role,
    actorUid: outcome.shopId, createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, ...outcome };
});

exports.listShopStaff = functions.https.onCall(async (data, context) => {
  const ownerUid = await requireActiveShop(context);
  const snap = await db.collection("shopMembers").where("shopId", "==", ownerUid).limit(100).get();
  return { maxStaff: 3, totalAccounts: 1 + snap.size, members: snap.docs.map(doc => {
    const x = doc.data();
    return { uid: doc.id, email: x.email || "", role: x.role || "employee", canPrint: x.canPrint === true };
  }) };
});


// Owner-controlled receipt and report printing permission for each staff account.
exports.setShopStaffPrintPermission = functions.https.onCall(async (data, context) => {
  const ownerUid = await requireActiveShop(context);
  const memberUid = String(data.memberUid || "").trim();
  const canPrint = data.canPrint === true;
  if (!memberUid || memberUid === ownerUid || memberUid.length > 128) {
    throw new functions.https.HttpsError("invalid-argument", "ဝန်ထမ်းအကောင့် ID မမှန်ပါ။");
  }
  const memberRef = db.collection("shopMembers").doc(memberUid);
  const memberSnap = await memberRef.get();
  if (!memberSnap.exists || memberSnap.data().shopId !== ownerUid) {
    throw new functions.https.HttpsError("not-found", "ဤဆိုင်၏ ဝန်ထမ်းအကောင့် မတွေ့ပါ။");
  }
  const staff = await admin.auth().getUser(memberUid);
  const claims = { ...(staff.customClaims || {}), shopId: ownerUid,
    shopRole: memberSnap.data().role || "employee", canPrint };
  await admin.auth().setCustomUserClaims(memberUid, claims);
  await memberRef.set({ canPrint, permissionsUpdatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
  await db.collection("users").doc(ownerUid).collection("auditLogs").add({
    action: "staff_print_permission_changed", targetUid: memberUid, canPrint,
    actorUid: ownerUid, createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, canPrint };
});

// Shop owner announcements are written/read through trusted callables so staff
// do not need direct access to the owner's private appData document.
exports.publishShopAnnouncement = functions.https.onCall(async (data, context) => {
  const ownerUid = await requireActiveShop(context);
  const title = String(data.title || "").trim().slice(0, 120);
  const message = String(data.message || "").trim().slice(0, 600);
  if (title.length < 2 || message.length < 2) {
    throw new functions.https.HttpsError("invalid-argument", "ကြေညာချက်ခေါင်းစဉ်နှင့် စာသားထည့်ပါ။");
  }
  const ref = await db.collection("shopAnnouncements").doc(ownerUid).collection("items").add({
    title, message, ownerUid, createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, id: ref.id };
});

exports.listShopAnnouncements = functions.https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError("unauthenticated", "Login လိုအပ်သည်။");
  const claims = context.auth.token || {};
  let ownerUid = "";
  if (claims.shopId) {
    ownerUid = String(claims.shopId);
    const member = await db.collection("shopMembers").doc(context.auth.uid).get();
    if (!member.exists || member.data().shopId !== ownerUid) {
      throw new functions.https.HttpsError("permission-denied", "ဆိုင်ဝန်ထမ်းခွင့်ပြုချက် မရှိပါ။");
    }
  } else {
    ownerUid = await requireActiveShop(context);
  }
  const snap = await db.collection("shopAnnouncements").doc(ownerUid).collection("items")
    .orderBy("createdAt", "desc").limit(20).get();
  return { announcements: snap.docs.map(doc => {
    const x = doc.data();
    return { id: doc.id, title: x.title || "", message: x.message || "",
      createdAt: x.createdAt && x.createdAt.toDate ? x.createdAt.toDate().toISOString() : "" };
  }) };
});

exports.removeShopStaff = functions.https.onCall(async (data, context) => {
  const ownerUid = await requireActiveShop(context);
  const memberUid = String(data.memberUid || "").trim();
  if (!memberUid || memberUid === ownerUid || memberUid.length > 128) {
    throw new functions.https.HttpsError("invalid-argument", "ဝန်ထမ်းအကောင့် ID မမှန်ပါ။");
  }
  const ref = db.collection("shopMembers").doc(memberUid);
  const membershipControlRef = db.collection("shops").doc(ownerUid).collection("controls").doc("staff");
  let removed = false;
  await db.runTransaction(async tx => {
    const membersQuery = db.collection("shopMembers").where("shopId", "==", ownerUid);
    const [controlSnap, membersSnap, snap] = await Promise.all([
      tx.get(membershipControlRef), tx.get(membersQuery), tx.get(ref)
    ]);
    if (!snap.exists || snap.data().shopId !== ownerUid) {
      throw new functions.https.HttpsError("not-found", "ဤဆိုင်၏ ဝန်ထမ်းအကောင့် မတွေ့ပါ။");
    }
    tx.delete(ref);
    tx.set(membershipControlRef, {
      staffCount: Math.max(0, membersSnap.size - 1),
      staffLimit: 3,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    removed = true;
  });
  if (!removed) throw new functions.https.HttpsError("internal", "ဝန်ထမ်းအကောင့် ဖယ်ရှားမရပါ။");
  const staff = await admin.auth().getUser(memberUid);
  const claims = { ...(staff.customClaims || {}) };
  if (claims.shopId === ownerUid) {
    delete claims.shopId;
    delete claims.shopRole;
    delete claims.canPrint;
    await admin.auth().setCustomUserClaims(memberUid, claims);
  }
  await db.collection("users").doc(ownerUid).collection("auditLogs").add({
    action: "staff_removed", targetUid: memberUid, actorUid: ownerUid,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true };
});



async function requireBackupShop(context) {
  if (!context.auth) {
    throw new functions.https.HttpsError("unauthenticated", "Login လိုအပ်သည်။");
  }
  const email = String(context.auth.token.email || "").trim().toLowerCase();
  if (email === OWNER_EMAIL && context.auth.token.email_verified === true) {
    return context.auth.uid;
  }
  return requireActiveShop(context);
}

// Owner-scoped cloud backups. Snapshots are created and restored only by trusted Functions.
// Keep the latest 10 snapshots per shop; reject oversized records before Firestore's 1 MiB limit.
exports.createCloudBackup = functions.https.onCall(async (data, context) => {
  const uid = await requireBackupShop(context);
  const appRef = db.collection("users").doc(uid).collection("private").doc("appData");
  const centerRef = db.collection("users").doc(uid).collection("private").doc("centerManagement");
  const [appSnap, centerSnap] = await Promise.all([appRef.get(), centerRef.get()]);
  if (!appSnap.exists || !appSnap.data().data) {
    throw new functions.https.HttpsError("failed-precondition", "Cloud အရောင်းဒေတာ မတွေ့ပါ။ အရင် Cloud သိမ်းပါ။");
  }
  const snapshot = {
    data: appSnap.data().data,
    centerManagement: centerSnap.exists ? (centerSnap.data().center || null) : null
  };
  const serialized = JSON.stringify(snapshot);
  if (Buffer.byteLength(serialized, "utf8") > 700000) {
    throw new functions.https.HttpsError("resource-exhausted", "Backup ဒေတာ 700KB ကျော်နေသည်။ ဓာတ်ပုံအရွယ်အစားလျှော့ပြီး JSON Backup ကို ဖုန်းထဲသိမ်းပါ။");
  }
  const backups = db.collection("users").doc(uid).collection("backups");
  const ref = backups.doc();
  await ref.set({
    data: snapshot.data,
    centerManagement: snapshot.centerManagement,
    sizeBytes: Buffer.byteLength(serialized, "utf8"),
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    createdBy: uid
  });
  const old = await backups.orderBy("createdAt", "desc").offset(10).limit(100).get();
  if (!old.empty) {
    const batch = db.batch();
    old.docs.forEach(doc => batch.delete(doc.ref));
    await batch.commit();
  }
  return { ok: true, backupId: ref.id, sizeBytes: Buffer.byteLength(serialized, "utf8") };
});

exports.listCloudBackups = functions.https.onCall(async (data, context) => {
  const uid = await requireBackupShop(context);
  const snap = await db.collection("users").doc(uid).collection("backups")
    .orderBy("createdAt", "desc").limit(10).get();
  return { backups: snap.docs.map(doc => {
    const x = doc.data();
    return {
      id: doc.id,
      sizeBytes: Number(x.sizeBytes || 0),
      createdAt: x.createdAt && x.createdAt.toDate ? x.createdAt.toDate().toISOString() : ""
    };
  }) };
});

exports.restoreCloudBackup = functions.https.onCall(async (data, context) => {
  const uid = await requireBackupShop(context);
  const backupId = String(data.backupId || "").trim();
  if (!/^[A-Za-z0-9]{10,40}$/.test(backupId)) {
    throw new functions.https.HttpsError("invalid-argument", "Backup ID မမှန်ပါ။");
  }

  const userRef = db.collection("users").doc(uid);
  const backupRef = userRef.collection("backups").doc(backupId);
  const appRef = userRef.collection("private").doc("appData");
  const centerRef = userRef.collection("private").doc("centerManagement");
  const preRestoreRef = userRef.collection("backups").doc();

  // Read and restore both private documents in one transaction. This prevents
  // a partial restore if the process fails between appData and centerManagement.
  await db.runTransaction(async tx => {
    const [backupSnap, currentAppSnap, currentCenterSnap] = await Promise.all([
      tx.get(backupRef), tx.get(appRef), tx.get(centerRef)
    ]);
    if (!backupSnap.exists) {
      throw new functions.https.HttpsError("not-found", "Cloud Backup မတွေ့ပါ။");
    }

    const saved = backupSnap.data();
    if (!saved.data || !Array.isArray(saved.data.products) ||
        !Array.isArray(saved.data.sales)) {
      throw new functions.https.HttpsError("failed-precondition", "Backup ဒေတာပုံစံ မမှန်ပါ။");
    }
    const restorePayload = JSON.stringify({
      data: saved.data,
      centerManagement: saved.centerManagement || null
    });
    if (Buffer.byteLength(restorePayload, "utf8") > 700000) {
      throw new functions.https.HttpsError("resource-exhausted", "Backup ဒေတာအရွယ်အစား ကန့်သတ်ချက်ကျော်နေသည်။");
    }

    if (currentAppSnap.exists && currentAppSnap.data().data) {
      const currentData = currentAppSnap.data().data;
      const currentCenter = currentCenterSnap.exists
        ? (currentCenterSnap.data().center || null) : null;
      const currentSerialized = JSON.stringify({
        data: currentData,
        centerManagement: currentCenter
      });
      const currentSize = Buffer.byteLength(currentSerialized, "utf8");
      if (currentSize <= 700000) {
        tx.create(preRestoreRef, {
          data: currentData,
          centerManagement: currentCenter,
          sizeBytes: currentSize,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          createdBy: uid,
          label: "Automatic pre-restore backup"
        });
      }
    }

    tx.set(appRef, {
      data: saved.data,
      updatedByDevice: "cloud-restore",
      restoredFromBackupId: backupId,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    if (saved.centerManagement) {
      tx.set(centerRef, {
        center: saved.centerManagement,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
    } else {
      tx.delete(centerRef);
    }
  });

  return { ok: true, backupId };
});

// Platform owner announcements for all signed-in AK Sale customers.
exports.publishGlobalAnnouncement = functions.https.onCall(async (data, context) => {
  const ownerEmail = requireAdmin(context);
  const title = String(data.title || "").trim().slice(0, 120);
  const message = String(data.message || "").trim().slice(0, 800);
  if (title.length < 2 || message.length < 2) {
    throw new functions.https.HttpsError("invalid-argument", "ကြေညာချက်ခေါင်းစဉ်နှင့် စာသားထည့်ပါ။");
  }
  const ref = await db.collection("globalAnnouncements").add({
    title, message, ownerEmail, active: true,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, id: ref.id };
});

exports.listGlobalAnnouncements = functions.https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError("unauthenticated", "Login လိုအပ်သည်။");
  const snap = await db.collection("globalAnnouncements").where("active", "==", true)
    .orderBy("createdAt", "desc").limit(15).get();
  return { announcements: snap.docs.map(doc => {
    const x = doc.data();
    return { id: doc.id, title: x.title || "", message: x.message || "",
      createdAt: x.createdAt && x.createdAt.toDate ? x.createdAt.toDate().toISOString() : "" };
  }) };
});


// Scalable shop workspace API. All shop POS data is partitioned by shopId,
// not by the staff member's personal UID. Client SDKs never write these paths.
const WORKSPACE_ARRAYS = ["products","sales","purchases","people","payments","expenses"];
const WORKSPACE_READ_ROLES = ["manager","cashier","employee"];
async function workspaceIdentity(context) {
  if (!context.auth) throw new functions.https.HttpsError("unauthenticated","Login လိုအပ်သည်။");
  const claims=context.auth.token||{};
  const email=String(context.auth.token.email||"").trim().toLowerCase();
  const isPlatformOwner=email===OWNER_EMAIL && context.auth.token.email_verified===true;
  if (isPlatformOwner) return {shopId:context.auth.uid,role:"owner",isOwner:true};
  // The primary shop owner is the license UID itself and is not duplicated in
  // shopMembers. Route this identity through the active-license check instead
  // of treating it as a secondary member.
  if (claims.shopId && String(claims.shopId) === String(context.auth.uid) &&
      claims.shopRole === "owner") {
    const ownerShopId = await requireActiveShop(context);
    return {shopId:ownerShopId,role:"owner",isOwner:true};
  }
  if (claims.shopId && context.auth.token.email_verified === true &&
      WORKSPACE_READ_ROLES.includes(String(claims.shopRole||""))) {
    return {shopId:String(claims.shopId),role:String(claims.shopRole),isOwner:false};
  }
  // Any paid, licensed account without a shopId claim is the owner of its own shop.
  // This lets normal subscribing merchants use the same isolated workspace as their staff.
  const ownerUid=await requireActiveShop(context);
  return {shopId:ownerUid,role:"owner",isOwner:true};
}
async function verifyWorkspaceMember(context, identity) {
  if (identity.isOwner) return;
  const member=await db.collection("shopMembers").doc(context.auth.uid).get();
  if (!member.exists || member.data().shopId!==identity.shopId ||
      member.data().role!==identity.role) {
    throw new functions.https.HttpsError("permission-denied","ဆိုင်ဝန်ထမ်းအဖွဲ့ဝင်ခွင့် မမှန်ပါ။");
  }
  const license=await db.collection("licenses").doc(identity.shopId).get();
  const l=license.data()||{};
  if (!license.exists || l.status!=="active" || !l.expiresAt ||
      l.expiresAt.toMillis()<=Date.now()) {
    throw new functions.https.HttpsError("permission-denied","ဆိုင် Subscription သက်တမ်း မရှိပါ။");
  }
}
function workspaceCanWrite(role,key) {
  if (role==="owner") return true;
  if (role==="manager") return false;
  if (role==="cashier") return ["products","sales","payments","people"].includes(key);
  if (role==="employee") return ["products","sales","payments"].includes(key);
  return false;
}
function workspaceCanRead(role,key) {
  if (role==="owner" || role==="manager") return true;
  if (role==="cashier" || role==="employee") return ["products","sales","people","payments"].includes(key);
  return false;
}
function workspaceDocId(value,index) {
  const raw=String(value && value.id || ("row_"+index));
  return raw.replace(/[^A-Za-z0-9_-]/g,"_").slice(0,120) || ("row_"+index);
}
exports.loadShopWorkspace = functions.https.onCall(async (data,context)=>{
  const identity=await workspaceIdentity(context);
  await verifyWorkspaceMember(context,identity);
  const root=db.collection("shops").doc(identity.shopId).collection("workspace").doc("current");
  const metaSnap=await root.get();
  const meta=metaSnap.exists?metaSnap.data():{};
  const pointers=meta.collections||{};
  const result={shop:{},centerManagement:null};
  for (const key of WORKSPACE_ARRAYS) {
    if (!workspaceCanRead(identity.role,key)) continue;
    const version=pointers[key];
    if (!version) { result[key]=[]; continue; }
    const snap=await db.collection("shops").doc(identity.shopId)
      .collection("workspaceVersions").doc(version).collection(key).get();
    result[key]=snap.docs.map(d=>d.data().record);
  }
  if (identity.role==="owner"||identity.role==="manager") {
    result.shop=meta.shop||{};
    result.centerManagement=meta.centerManagement||null;
  }
  return {ok:true,shopId:identity.shopId,role:identity.role,revision:Number(meta.revision||0),data:result};
});


/**
 * Idempotent, server-authoritative native sale sync.
 * Inventory is re-read and decremented in the same Firestore transaction as
 * the sale document, preventing two devices from selling the same final stock.
 */
exports.syncNativeSale = functions.https.onCall(async (data, context) => {
  const identity = await workspaceIdentity(context);
  await verifyWorkspaceMember(context, identity);
  if (!["owner", "manager", "cashier", "employee"].includes(identity.role)) {
    throw new functions.https.HttpsError("permission-denied", "ဤအကောင့်တွင် အရောင်း Sync ခွင့်မရှိပါ။");
  }
  const sale = data && data.sale;
  const lines = data && data.lines;
  const payments = data && data.payments;
  const ledgerEntry = data && data.customerLedgerEntry || null;
  if (!sale || typeof sale !== "object" || !Array.isArray(lines) || !Array.isArray(payments)) {
    throw new functions.https.HttpsError("invalid-argument", "Sale Sync ဒေတာပုံစံ မမှန်ပါ။");
  }
  const saleId = String(sale.id || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(saleId) ||
      String(sale.shopId || "") !== identity.shopId ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(String(sale.requestFingerprint || "")) &&
      !/^[a-f0-9]{64}$/i.test(String(sale.requestFingerprint || ""))) {
    throw new functions.https.HttpsError("invalid-argument", "Sale ID သို့မဟုတ် Shop ID မမှန်ပါ။");
  }
  const saleCreatorUid = String(sale.createdByUid || context.auth.uid);
  if (saleCreatorUid !== context.auth.uid && saleCreatorUid !== identity.shopId) {
    const creatorMember = await db.collection("shopMembers").doc(saleCreatorUid).get();
    const creatorData = creatorMember.data() || {};
    if (!creatorMember.exists || creatorData.shopId !== identity.shopId ||
        creatorData.status !== "active" ||
        !["owner", "manager", "cashier", "employee"].includes(String(creatorData.role || ""))) {
      throw new functions.https.HttpsError("permission-denied", "အရောင်းဖန်တီးသူသည် ဤဆိုင်၏ အသက်ဝင်သောအဖွဲ့ဝင် မဟုတ်ပါ။");
    }
  }
  if (lines.length < 1 || lines.length > 300 || payments.length > 30) {
    throw new functions.https.HttpsError("resource-exhausted", "Sale items သို့မဟုတ် payments အရေအတွက် ကန့်သတ်ချက်ကျော်နေသည်။");
  }
  const currency = String(sale.currencyCode || "").toUpperCase();
  if (!["MMK", "CNY"].includes(currency)) throw new functions.https.HttpsError("invalid-argument", "ငွေကြေးအမျိုးအစား မမှန်ပါ။");
  const factor = currency === "CNY" ? 100 : 1;
  const safeInt = value => Number.isSafeInteger(Number(value)) && Number(value) >= 0;
  const qtyLineIds = new Set();
  let subtotal = 0;
  const normalizedLines = lines.map(line => {
    const productId = String(line.productId || "");
    const lineId = String(line.id || "");
    const qty = Number(line.quantityMilli);
    const price = Number(line.unitPriceMinor);
    const total = Number(line.lineTotalMinor);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(productId) ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(lineId) || qty <= 0 ||
        !Number.isSafeInteger(qty) || !safeInt(price) || !safeInt(total) ||
        line.currencyCode !== currency ||
        !["RETAIL", "WHOLESALE", "CUSTOM"].includes(String(line.priceType || "")) ||
        qtyLineIds.has(productId)) {
      throw new functions.https.HttpsError("invalid-argument", "Sale line တစ်ခု၏ ဒေတာ မမှန်ပါ။");
    }
    qtyLineIds.add(productId);
    const expectedTotal = Math.round(qty * price / 1000);
    if (!Number.isSafeInteger(expectedTotal) || expectedTotal !== total) {
      throw new functions.https.HttpsError("invalid-argument", "ပစ္စည်းတန်ဖိုး တွက်ချက်မှု မကိုက်ညီပါ။");
    }
    subtotal += total;
    if (!Number.isSafeInteger(subtotal)) throw new functions.https.HttpsError("invalid-argument", "Sale subtotal အလွန်ကြီးနေသည်။");
    return {
      id: lineId, productId, skuSnapshot: String(line.skuSnapshot || "").slice(0, 100),
      nameSnapshot: String(line.nameSnapshot || "").slice(0, 180),
      unit: String(line.unit || "ခု").slice(0, 30), currencyCode: currency,
      quantityMilli: qty, unitPriceMinor: price, lineTotalMinor: total,
      priceType: String(line.priceType), createdAtMillis: Number(line.createdAtMillis || sale.createdAtMillis)
    };
  });
  const discount = Number(sale.discountMinor);
  const total = Number(sale.totalMinor);
  const tendered = Number(sale.tenderedMinor);
  const change = Number(sale.changeMinor);
  const balance = Number(sale.balanceDueMinor);
  if (![discount, total, tendered, change, balance].every(safeInt) ||
      discount > subtotal || total !== subtotal - discount ||
      change !== Math.max(tendered - total, 0) ||
      balance !== Math.max(total - tendered, 0) ||
      (balance > 0 && !String(sale.customerId || "").trim())) {
    throw new functions.https.HttpsError("invalid-argument", "Sale subtotal, discount, payment သို့မဟုတ် balance မကိုက်ညီပါ။");
  }
  if (discount > 0 && ["cashier", "employee"].includes(identity.role)) {
    throw new functions.https.HttpsError("permission-denied", "Cashier/Employee သည် discount မပေးနိုင်ပါ။");
  }
  const paymentIds = new Set();
  const normalizedPayments = payments.map(payment => {
    const amount = Number(payment.amountMinor);
    const paymentId = String(payment.id || "");
    const paymentTime = Number(payment.createdAtMillis || sale.createdAtMillis);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(paymentId) || paymentIds.has(paymentId) ||
        !safeInt(amount) || amount <= 0 || !Number.isSafeInteger(paymentTime) || paymentTime <= 0 ||
        !["CASH", "BANK_TRANSFER", "CARD", "MOBILE_WALLET", "OTHER"].includes(String(payment.tenderType || "").toUpperCase())) {
      throw new functions.https.HttpsError("invalid-argument", "Payment ဒေတာ မမှန်ပါ။");
    }
    paymentIds.add(paymentId);
    return {
      id: paymentId, tenderType: String(payment.tenderType).toUpperCase(),
      amountMinor: amount, reference: String(payment.reference || "").slice(0, 160),
      createdAtMillis: paymentTime, createdByUid: saleCreatorUid
    };
  });
  const paidSum = normalizedPayments.reduce((sum, p) => sum + p.amountMinor, 0);
  if (!Number.isSafeInteger(paidSum) || paidSum !== tendered ||
      change > normalizedPayments.filter(p => p.tenderType === "CASH").reduce((sum,p)=>sum+p.amountMinor,0)) {
    throw new functions.https.HttpsError("invalid-argument", "Payment စုစုပေါင်း မကိုက်ညီပါ။");
  }
  const movements = Array.isArray(data.stockMovements) ? data.stockMovements : [];
  if (movements.length !== normalizedLines.length) {
    throw new functions.https.HttpsError("invalid-argument", "Stock movement အရေအတွက် မကိုက်ညီပါ။");
  }
  const movementByProduct = new Map();
  for (const movement of movements) {
    const productId = String(movement.productId || "");
    const movementId = String(movement.id || "");
    const delta = Number(movement.quantityDeltaMilli);
    const balanceAfter = Number(movement.balanceAfterMilli);
    const movementTime = Number(movement.createdAtMillis || sale.createdAtMillis);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(movementId) ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(productId) ||
        !Number.isSafeInteger(delta) || delta >= 0 ||
        !safeInt(balanceAfter) || !Number.isSafeInteger(movementTime) || movementTime <= 0 ||
        movementByProduct.has(productId)) {
      throw new functions.https.HttpsError("invalid-argument", "Stock movement ဒေတာ မမှန်ပါ။");
    }
    movementByProduct.set(productId, {
      id: movementId, productId, quantityDeltaMilli: delta,
      balanceAfterMilli: balanceAfter,
      reason: String(movement.reason || "").slice(0, 160),
      createdAtMillis: movementTime
    });
  }
  for (const line of normalizedLines) {
    const movement = movementByProduct.get(line.productId);
    if (!movement || movement.quantityDeltaMilli !== -line.quantityMilli) {
      throw new functions.https.HttpsError("invalid-argument", "Stock movement ပမာဏသည် အရောင်းလိုင်းနှင့် မကိုက်ညီပါ။");
    }
  }
  let normalizedLedger = null;
  if (ledgerEntry) {
    const ledgerId = String(ledgerEntry.id || "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(ledgerId) ||
        !sale.customerId || String(ledgerEntry.customerId || "") !== String(sale.customerId) ||
        String(ledgerEntry.entryType || "").toUpperCase() !== "DEBIT" ||
        String(ledgerEntry.currencyCode || "").toUpperCase() !== currency ||
        Number(ledgerEntry.debitMinor) !== balance || Number(ledgerEntry.creditMinor) !== 0 ||
        balance <= 0) {
      throw new functions.https.HttpsError("invalid-argument", "Customer ledger entry သည် အရောင်းလက်ကျန်နှင့် မကိုက်ညီပါ။");
    }
    normalizedLedger = {
      id: ledgerId, customerId: String(ledgerEntry.customerId),
      entryType: "DEBIT", currencyCode: currency,
      debitMinor: balance, creditMinor: 0
    };
  } else if (balance > 0) {
    throw new functions.https.HttpsError("invalid-argument", "အကြွေးကျန်အတွက် Customer ledger entry လိုအပ်သည်။");
  }
  const productCollection = db.collection("shops").doc(identity.shopId).collection("pos").doc("products").collection("records");
  const salesCollection = db.collection("shops").doc(identity.shopId).collection("pos").doc("sales").collection("records");
  const saleRef = salesCollection.doc(saleId);
  return db.runTransaction(async tx => {
    const existing = await tx.get(saleRef);
    if (existing.exists) {
      if (String(existing.data().requestFingerprint || "") !== String(sale.requestFingerprint)) {
        throw new functions.https.HttpsError("already-exists", "ဤ Sale ID ကို အခြားအရောင်းအတွက် အသုံးပြုပြီးဖြစ်သည်။");
      }
      return { ok: true, alreadySynced: true, saleId };
    }
    const productRefs = normalizedLines.map(line => productCollection.doc(line.productId));
    const productSnaps = await Promise.all(productRefs.map(ref => tx.get(ref)));
    const stockUpdates = [];
    for (let index = 0; index < normalizedLines.length; index++) {
      const line = normalizedLines[index];
      const snap = productSnaps[index];
      if (!snap.exists) throw new functions.https.HttpsError("failed-precondition", "Cloud တွင် ပစ္စည်းမတွေ့ပါ။ Sync ပြန်လုပ်ပါ။");
      const product = snap.data() || {};
      if (product.archived === true || String(product.currencyCode || "MMK").toUpperCase() !== currency) {
        throw new functions.https.HttpsError("failed-precondition", "ပစ္စည်းအခြေအနေ သို့မဟုတ် ငွေကြေး မကိုက်ညီပါ။");
      }
      const expectedPrice = line.priceType === "RETAIL" ? product.retail :
        line.priceType === "WHOLESALE" ? product.wholesale : line.unitPriceMinor / factor;
      if (line.priceType !== "CUSTOM" && Math.round(Number(expectedPrice) * factor) !== line.unitPriceMinor) {
        throw new functions.https.HttpsError("failed-precondition", "Cloud ပစ္စည်းဈေးနှုန်း ပြောင်းလဲထားသည်။ Cart ပြန်တည်ဆောက်ပါ။");
      }
      if (line.priceType !== "RETAIL" && !["owner", "manager"].includes(identity.role)) {
        throw new functions.https.HttpsError("permission-denied", "Wholesale/Custom ဈေးနှုန်းကို Owner သို့ Manager သာ သုံးနိုင်သည်။");
      }
      const currentStock = Number(product.stock || 0);
      const currentStockMilli = Math.round(currentStock * 1000);
      const requiredQty = line.quantityMilli / 1000;
      const nextStock = currentStock - requiredQty;
      const movement = movementByProduct.get(line.productId);
      if (!Number.isFinite(currentStock) || !Number.isSafeInteger(currentStockMilli) ||
          Math.abs(currentStock * 1000 - currentStockMilli) > 0.000001 ||
          currentStock < requiredQty || nextStock < 0 ||
          !movement || movement.balanceAfterMilli !== currentStockMilli - line.quantityMilli) {
        throw new functions.https.HttpsError("failed-precondition", "Cloud stock မလုံလောက်ပါ သို့မဟုတ် Stock movement မကိုက်ညီပါ။ အရောင်းကို မသိမ်းပါ။");
      }
      stockUpdates.push({ ref: snap.ref, stock: nextStock });
    }
      const createdAtMillis = Number(sale.createdAtMillis);
    const expectedStatus = balance === 0 ? "PAID" : (tendered === 0 ? "CREDIT" : "PARTIAL");
    if (!Number.isSafeInteger(createdAtMillis) || createdAtMillis <= 0 ||
        !String(sale.receiptNumber || "").trim() ||
        String(sale.status || "").toUpperCase() !== expectedStatus) {
      throw new functions.https.HttpsError("invalid-argument", "Sale status, receipt number သို့မဟုတ် timestamp မမှန်ပါ။");
    }
    const saleRecord = {
      id: saleId, shopId: identity.shopId, receiptNumber: String(sale.receiptNumber).slice(0, 100),
      currencyCode: currency, subtotalMinor: subtotal, discountMinor: discount, totalMinor: total,
      tenderedMinor: tendered, changeMinor: change, balanceDueMinor: balance,
      status: expectedStatus, customerId: sale.customerId || null,
      createdAtMillis, createdByUid: saleCreatorUid,
      requestFingerprint: String(sale.requestFingerprint), lines: normalizedLines,
      payments: normalizedPayments, stockMovements: normalizedLines.map(line => {
        const movement = movementByProduct.get(line.productId);
        return movement;
      }),
      customerLedgerEntry: normalizedLedger,
      syncedAt: admin.firestore.FieldValue.serverTimestamp()
    };
    tx.create(saleRef, saleRecord);
    for (const update of stockUpdates) {
      tx.update(update.ref, { stock: update.stock, updatedAtMillis: Date.now() });
    }
    return { ok: true, alreadySynced: false, saleId };
  });
});


/**
 * Applies an explicit stock count correction only if the cloud quantity still
 * equals the quantity the operator originally edited. This prevents stale
 * offline product edits from restoring stock sold on another device.
 */
exports.syncNativeStockAdjustment = functions.https.onCall(async (data, context) => {
  const identity = await workspaceIdentity(context);
  await verifyWorkspaceMember(context, identity);
  if (!["owner", "manager"].includes(identity.role)) {
    throw new functions.https.HttpsError("permission-denied", "Stock ချိန်ညှိခွင့်ကို Owner သို့ Manager သာ ရရှိသည်။");
  }
  const adjustment = data && data.adjustment;
  if (!adjustment || typeof adjustment !== "object") {
    throw new functions.https.HttpsError("invalid-argument", "Stock adjustment ဒေတာ မမှန်ပါ။");
  }
  const id = String(adjustment.id || "");
  const shopId = String(adjustment.shopId || "");
  const productId = String(adjustment.productId || "");
  const expectedStockMilli = Number(adjustment.expectedStockMilli);
  const newStockMilli = Number(adjustment.newStockMilli);
  const createdAtMillis = Number(adjustment.createdAtMillis);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(productId) ||
      shopId !== identity.shopId ||
      !Number.isSafeInteger(expectedStockMilli) || expectedStockMilli < 0 ||
      !Number.isSafeInteger(newStockMilli) || newStockMilli < 0 ||
      !Number.isSafeInteger(createdAtMillis) || createdAtMillis <= 0 ||
      expectedStockMilli === newStockMilli) {
    throw new functions.https.HttpsError("invalid-argument", "Stock adjustment အချက်အလက် မမှန်ပါ။");
  }
  const shop = db.collection("shops").doc(identity.shopId).collection("pos");
  const productRef = shop.doc("products").collection("records").doc(productId);
  const adjustmentRef = shop.doc("stockAdjustments").collection("records").doc(id);
  return db.runTransaction(async tx => {
    const prior = await tx.get(adjustmentRef);
    if (prior.exists) {
      const old = prior.data() || {};
      if (old.productId !== productId || old.expectedStockMilli !== expectedStockMilli ||
          old.newStockMilli !== newStockMilli) {
        throw new functions.https.HttpsError("already-exists", "Stock adjustment ID ကို အခြားလုပ်ဆောင်မှုတွင် အသုံးပြုပြီးဖြစ်သည်။");
      }
      return { ok: true, alreadyApplied: true, adjustmentId: id };
    }
    const productSnap = await tx.get(productRef);
    if (!productSnap.exists) {
      throw new functions.https.HttpsError("failed-precondition", "Stock ချိန်ညှိမည့် ပစ္စည်းကို Cloud တွင် မတွေ့ပါ။");
    }
    const product = productSnap.data() || {};
    const cloudStock = Number(product.stock || 0);
    const cloudStockMilli = Math.round(cloudStock * 1000);
    if (!Number.isFinite(cloudStock) || !Number.isSafeInteger(cloudStockMilli) ||
        Math.abs(cloudStock * 1000 - cloudStockMilli) > 0.000001 ||
        cloudStockMilli !== expectedStockMilli) {
      throw new functions.https.HttpsError("aborted", "Cloud လက်ကျန်စာရင်း ပြောင်းလဲနေသည်။ ပစ္စည်းစာရင်းကို ပြန် Sync လုပ်ပြီးမှ ချိန်ညှိပါ။");
    }
    tx.update(productRef, {
      stock: newStockMilli / 1000,
      updatedAtMillis: Date.now()
    });
    tx.create(adjustmentRef, {
      id, shopId: identity.shopId, productId,
      expectedStockMilli, newStockMilli,
      deltaMilli: newStockMilli - expectedStockMilli,
      createdAtMillis, createdByUid: context.auth.uid,
      syncedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return { ok: true, alreadyApplied: false, adjustmentId: id };
  });
});

exports.saveShopWorkspace = functions.https.onCall(async (data,context)=>{
  const identity=await workspaceIdentity(context);
  await verifyWorkspaceMember(context,identity);
  const input=data && data.data;
  if (!input || typeof input!=="object" || Array.isArray(input)) {
    throw new functions.https.HttpsError("invalid-argument","Workspace ဒေတာပုံစံ မမှန်ပါ။");
  }
  const root=db.collection("shops").doc(identity.shopId).collection("workspace").doc("current");
  const before=await root.get();
  const oldMeta=before.exists?before.data():{};
  const expected=Number(data.expectedRevision||0);
  const actual=Number(oldMeta.revision||0);
  if (expected!==actual) throw new functions.https.HttpsError("aborted","ဆိုင်ဒေတာကို အခြားဖုန်းမှ ပြင်ထားသည်။ Cloud ပြန်ဖတ်ပြီးမှ ထပ်သိမ်းပါ။");
  const pointers={...(oldMeta.collections||{})};
  const changed={};
  for (const key of WORKSPACE_ARRAYS) {
    if (!workspaceCanWrite(identity.role,key) || !Object.prototype.hasOwnProperty.call(input,key)) continue;
    if (!Array.isArray(input[key])) throw new functions.https.HttpsError("invalid-argument",key+" စာရင်းပုံစံ မမှန်ပါ။");
    if (input[key].length>100000) throw new functions.https.HttpsError("resource-exhausted",key+" စာရင်းသည် လက်ရှိ request အရွယ်အစားထက် ကျော်နေသည်။");
    if (key==="products" && ["cashier","employee"].includes(identity.role)) {
      const oldVersion=pointers.products;
      const oldSnap=oldVersion?await db.collection("shops").doc(identity.shopId).collection("workspaceVersions").doc(oldVersion).collection("products").get():null;
      const oldProducts=new Map((oldSnap?oldSnap.docs:[]).map(doc=>{const record=doc.data().record;return [String(record.id||doc.id),record]}));
      if (input.products.length!==oldProducts.size) throw new functions.https.HttpsError("permission-denied","ဝန်ထမ်းသည် ပစ္စည်းအသစ်ထည့်ခြင်း/ဖျက်ခြင်း မလုပ်နိုင်ပါ။ ဆိုင်ရှင်ထံ ဆက်သွယ်ပါ။");
      const canonical=value=>JSON.stringify(Object.keys(value||{}).filter(k=>k!=="stock"&&k!=="photo").sort().map(k=>[k,value[k]]));
      for (const product of input.products) {
        const beforeProduct=oldProducts.get(String(product&&product.id||""));
        if (!beforeProduct || canonical(beforeProduct)!==canonical(product) ||
            !Number.isFinite(Number(product.stock)) || Number(product.stock)<0) {
          throw new functions.https.HttpsError("permission-denied","ဝန်ထမ်းသည် ပစ္စည်းဈေးနှုန်း/အချက်အလက်ကို ပြင်ခွင့်မရှိပါ။ လက်ကျန်ပမာဏသာ အရောင်းနှင့်အတူ ပြောင်းနိုင်သည်။");
        }
      }
    }
    changed[key]=input[key];
  }
  if (identity.role==="owner") {
    if (input.shop && typeof input.shop==="object") changed.shop=input.shop;
    if (input.centerManagement && typeof input.centerManagement==="object") changed.centerManagement=input.centerManagement;
  }
  if (!Object.keys(changed).length) throw new functions.https.HttpsError("permission-denied","ဤရာထူးတွင် ပြင်ဆင်သိမ်းဆည်းခွင့် မရှိပါ။");
  const version=Date.now().toString(36)+"_"+crypto.randomBytes(5).toString("hex");
  for (const key of WORKSPACE_ARRAYS) {
    if (!Object.prototype.hasOwnProperty.call(changed,key)) continue;
    const rows=changed[key];
    const versionRef=db.collection("shops").doc(identity.shopId).collection("workspaceVersions").doc(version);
    for (let start=0;start<rows.length;start+=400) {
      const batch=db.batch();
      rows.slice(start,start+400).forEach((record,index)=>{
        const absolute=start+index;
        if (!record || typeof record!=="object" || Array.isArray(record)) {
          throw new functions.https.HttpsError("invalid-argument",key+" ထဲတွင် မှတ်တမ်းပုံစံမမှန်ပါ။");
        }
        const serialized=JSON.stringify(record);
        if (Buffer.byteLength(serialized,"utf8")>850000) {
          throw new functions.https.HttpsError("resource-exhausted",key+" ထဲရှိ မှတ်တမ်းတစ်ခု အရွယ်အစားကြီးလွန်းသည်။ ဓာတ်ပုံကို Cloud Storage သို့ သီးခြားသိမ်းရန်လိုသည်။");
        }
        const id=workspaceDocId(record,absolute);
        batch.set(versionRef.collection(key).doc(id),{record,recordId:id});
      });
      await batch.commit();
    }
    pointers[key]=version;
  }
  const nextRevision=actual+1;
  await db.runTransaction(async tx=>{
    const latest=await tx.get(root);
    const latestRevision=latest.exists?Number(latest.data().revision||0):0;
    if (latestRevision!==actual) throw new functions.https.HttpsError("aborted","တစ်ချိန်တည်းတွင် အခြားစက်မှ ဒေတာသိမ်းနေသည်။ ထပ်ဖတ်ပြီး ပြန်လုပ်ပါ။");
    const patch={revision:nextRevision,collections:pointers,updatedAt:admin.firestore.FieldValue.serverTimestamp(),updatedBy:context.auth.uid};
    if (changed.shop) patch.shop=changed.shop;
    if (changed.centerManagement) patch.centerManagement=changed.centerManagement;
    tx.set(root,patch,{merge:true});
  });
  await db.collection("shops").doc(identity.shopId).collection("auditLogs").add({
    action:"workspace_saved",revision:nextRevision,role:identity.role,actorUid:context.auth.uid,
    changedCollections:Object.keys(changed),createdAt:admin.firestore.FieldValue.serverTimestamp()
  });
  return {ok:true,revision:nextRevision,changedCollections:Object.keys(changed)};
});

// AI features are server-only. The OpenAI key is stored in Firebase Secret Manager,
// never shipped to the browser or APK. Only submitted ad fields and shop audit
// metadata are sent; POS sales, customer records, passwords and payment proofs are not.
async function akCallOpenAI(instructions, input, maxOutputTokens) {
  const apiKey = OPENAI_API_KEY.value();
  if (!apiKey) throw new functions.https.HttpsError("failed-precondition", "AI API Key မသတ်မှတ်ရသေးပါ။");
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { "Authorization": "Bearer " + apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gpt-6-luna", instructions, input, max_output_tokens: maxOutputTokens })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error("OpenAI request failed", response.status, payload.error && payload.error.type);
    throw new functions.https.HttpsError("unavailable", "AI ဝန်ဆောင်မှု ယာယီမရနိုင်ပါ။ နောက်မှပြန်စမ်းပါ။");
  }
  const output = (payload.output || []).flatMap(item => item.content || [])
    .filter(part => part.type === "output_text" && typeof part.text === "string")
    .map(part => part.text).join("\n").trim();
  if (!output) throw new functions.https.HttpsError("internal", "AI မှ စာသားပြန်မရရှိပါ။");
  return output.slice(0, 3000);
}

exports.akAiGenerateAd = functions.runWith({ secrets: [OPENAI_API_KEY], timeoutSeconds: 60, memory: "256MB" })
  .https.onCall(async (data, context) => {
    await requireActiveShop(context);
    const shopName = String(data.shopName || "").trim().slice(0, 90);
    const productName = String(data.productName || "").trim().slice(0, 100);
    const price = String(data.price || "").trim().slice(0, 80);
    const contact = String(data.contact || "").trim().slice(0, 100);
    if (productName.length < 2) throw new functions.https.HttpsError("invalid-argument", "ပစ္စည်းအမည် ထည့်ပါ။");
    const input = ["ဆိုင်: " + shopName, "ပစ္စည်း: " + productName,
      "ဈေးနှုန်း: " + (price || "မဖော်ပြထား"), "ဆက်သွယ်ရန်: " + (contact || "မဖော်ပြထား")].join("\n");
    const text = await akCallOpenAI(
      "သင်သည် မြန်မာနိုင်ငံရှိ Hardware နှင့် Electrical ဆိုင်များအတွက် ကြော်ငြာစာသားရေးသူဖြစ်သည်။ မြန်မာဘာသာဖြင့် တိုတောင်းပြီး ယုံကြည်စိတ်ချရသော Social Media caption တစ်ခုနှင့် hashtag 5 ခုအထိရေးပါ။ ပေးထားသော အချက်အလက်ထက်ပို၍ အရည်အသွေး၊ အာမခံ၊ stock၊ discount၊ origin သို့မဟုတ် delivery အကြောင်း မတီထွင်ပါနှင့်။ ဈေးနှုန်းနှင့် ဆက်သွယ်ရန်ကို ပေးထားမှသာ ထည့်ပါ။",
      input, 350
    );
    return { ok: true, text };
  });

exports.akAiSecurityReview = functions.runWith({ secrets: [OPENAI_API_KEY], timeoutSeconds: 60, memory: "256MB" })
  .https.onCall(async (data, context) => {
    const identity = await workspaceIdentity(context);
    await verifyWorkspaceMember(context, identity);
    const snap = await db.collection("shops").doc(identity.shopId)
      .collection("auditLogs").orderBy("createdAt", "desc").limit(40).get();
    const events = snap.docs.map(doc => {
      const x = doc.data() || {};
      return {
        action: String(x.action || "unknown").slice(0, 60),
        role: String(x.role || "unknown").slice(0, 30),
        actorIsOwner: x.actorUid === identity.shopId,
        changedCollections: Array.isArray(x.changedCollections) ? x.changedCollections.slice(0, 10) : [],
        at: x.createdAt && x.createdAt.toDate ? x.createdAt.toDate().toISOString() : null
      };
    });
    if (!events.length) {
      return { ok: true, text: "စစ်ဆေးနိုင်သော Cloud Audit မှတ်တမ်း မရှိသေးပါ။ မသင်္ကာသောလုပ်ဆောင်ချက်ရှိ/မရှိကို အတည်မပြုနိုင်ပါ။" };
    }
    const text = await akCallOpenAI(
      "သင်သည် defensive application security reviewer ဖြစ်သည်။ အောက်ပါ sanitized shop audit metadata ကိုသာ သုံး၍ အတိုချုံး မြန်မာလို သုံးသပ်ပါ။ ထူးခြားသော save burst၊ မမျှော်လင့်သော role/action pattern များကိုသာ သတိပေးပါ။ သက်သေမရှိလျှင် အန္တရာယ်ရှိသည်ဟု မစွပ်စွဲပါနှင့်။ ဤမှတ်တမ်းတွင် IP၊ failed login၊ device fingerprint မပါသောကြောင့် အဲဒီအရာများကို စစ်ပြီးပြီဟု မပြောပါနှင့်။ နောက်ဆုံးတွင် စစ်ဆေးမှုကန့်သတ်ချက်ကို ဖော်ပြပါ။",
      JSON.stringify({ eventCount: events.length, events }), 450
    );
    await db.collection("shops").doc(identity.shopId).collection("auditLogs").add({
      action: "ai_security_review", role: identity.role, actorUid: context.auth.uid,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return { ok: true, text };
  });


// -----------------------------------------------------------------------------
// AK Software POS Company Control Center API
// All company administration is server-side and callable only by the verified
// Google Platform Owner. The separate /company portal does not read tenant data.
// -----------------------------------------------------------------------------

exports.getCompanyDashboard = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const now = admin.firestore.Timestamp.now();
  const monthStart = admin.firestore.Timestamp.fromDate(
    new Date(new Date().getFullYear(), new Date().getMonth(), 1)
  );
  const licenses = db.collection("licenses");
  const [totalSnap, activeSnap, suspendedSnap, pendingSnap, inviteSnap,
    paymentSnap, openTicketSnap, capacitySnap] = await Promise.all([
    licenses.count().get(),
    licenses.where("status", "==", "active").count().get(),
    licenses.where("status", "==", "suspended").count().get(),
    licenses.where("status", "==", "pending_payment").count().get(),
    db.collection("pendingOwnerInvites")
      .where("status", "in", ["pending", "pending-secondary"]).count().get(),
    db.collection("platformPaymentLedger")
      .where("receivedAt", ">=", monthStart).count().get(),
    db.collection("companySupportTickets")
      .where("status", "in", ["open", "in_progress"]).count().get(),
    db.collection("platformMeta").doc("shopCapacity").get()
  ]);
  const count = snap => Number(snap.data()?.count || 0);
  const capacity = capacitySnap.data() || {};
  return {
    totalShops: count(totalSnap),
    activeShops: count(activeSnap),
    suspendedShops: count(suspendedSnap),
    pendingPaymentShops: count(pendingSnap),
    pendingInvites: count(inviteSnap),
    paymentsThisMonth: count(paymentSnap),
    openSupportTickets: count(openTicketSnap),
    activeShopCount: Number.isInteger(capacity.activeShopCount)
      ? capacity.activeShopCount : count(activeSnap),
    shopLimit: MAX_ACTIVE_SHOPS,
    monthlyFeeMmk: 30000,
    generatedAt: new Date().toISOString()
  };
});

exports.listCompanyShops = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const requested = Number(data.limit || 50);
  const limit = Number.isInteger(requested) ? Math.min(100, Math.max(1, requested)) : 50;
  const collection = db.collection("licenses");
  let query = collection.orderBy(admin.firestore.FieldPath.documentId()).limit(limit + 1);
  const cursor = String(data.cursor || "").trim();
  if (cursor && cursor.length <= 128) {
    const cursorSnap = await collection.doc(cursor).get();
    if (cursorSnap.exists) query = query.startAfter(cursorSnap);
  }
  const snap = await query.get();
  const page = snap.docs.slice(0, limit);
  const rows = page.map(doc => {
    const x = doc.data() || {};
    return {
      uid: doc.id,
      email: String(x.email || ""),
      secondEmail: String(x.secondEmail || ""),
      shopName: String(x.shopName || ""),
      industryType: String(x.industryType || ""),
      status: String(x.status || "unknown"),
      plan: String(x.plan || ""),
      trial: x.trial === true || x.plan === "trial-5-days",
      expiresAt: x.expiresAt && x.expiresAt.toDate
        ? x.expiresAt.toDate().toISOString() : "",
      createdAt: x.createdAt && x.createdAt.toDate
        ? x.createdAt.toDate().toISOString() : ""
    };
  });
  return {
    shops: rows,
    nextCursor: snap.docs.length > limit && page.length
      ? page[page.length - 1].id : ""
  };
});

exports.listCompanyInvites = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const snap = await db.collection("pendingOwnerInvites")
    .orderBy(admin.firestore.FieldPath.documentId()).limit(300).get();
  return {
    invites: snap.docs.map(doc => {
      const x = doc.data() || {};
      return {
        email: String(x.email || doc.id),
        primaryEmail: String(x.primaryEmail || ""),
        secondEmail: String(x.secondEmail || ""),
        shopName: String(x.shopName || ""),
        industryType: String(x.industryType || ""),
        status: String(x.status || ""),
        secondaryOwner: x.secondaryOwner === true,
        expiresAt: x.expiresAt && x.expiresAt.toDate
          ? x.expiresAt.toDate().toISOString() : ""
      };
    }).filter(x => ["pending", "pending-secondary"].includes(x.status))
  };
});

exports.updateCompanyShopExpiry = functions.https.onCall(async (data, context) => {
  const actor = requireAdmin(context);
  const uid = String(data.uid || "").trim();
  const expiresOn = String(data.expiresOn || "").trim();
  const plan = String(data.plan || "owner-managed").trim();
  const allowedPlans = new Set([
    "trial-5-days", "30-days", "90-days", "180-days", "365-days", "owner-managed"
  ]);
  if (!uid || uid.length > 128 || uid === context.auth.uid) {
    throw new functions.https.HttpsError("invalid-argument", "ဆိုင်အကောင့် ID မမှန်ပါ။");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn) || !allowedPlans.has(plan)) {
    throw new functions.https.HttpsError("invalid-argument", "သက်တမ်းရက် သို့မဟုတ် Package မမှန်ပါ။");
  }
  const endDate = new Date(expiresOn + "T23:59:59.999+06:30");
  if (!Number.isFinite(endDate.getTime()) || endDate.getTime() <= Date.now()) {
    throw new functions.https.HttpsError("invalid-argument", "သက်တမ်းကုန်ရက်သည် ယနေ့ထက် နောက်ကျရမည်။");
  }
  const target = await admin.auth().getUser(uid);
  if (String(target.email || "").trim().toLowerCase() === OWNER_EMAIL ||
      target.customClaims?.platformAdmin === true) {
    throw new functions.https.HttpsError("permission-denied", "Platform Owner အကောင့်ကို မပြင်နိုင်ပါ။");
  }
  const licenseRef = db.collection("licenses").doc(uid);
  const expiresAt = admin.firestore.Timestamp.fromDate(endDate);
  let nextStatus = "active";
  await db.runTransaction(async tx => {
    const licenseSnap = await tx.get(licenseRef);
    if (!licenseSnap.exists) {
      throw new functions.https.HttpsError("not-found", "ဆိုင် License မတွေ့ပါ။");
    }
    const current = licenseSnap.data() || {};
    // An explicitly suspended shop stays suspended until the owner separately
    // chooses Reactivate. Expiry extension alone must not bypass a suspension.
    nextStatus = current.status === "suspended" ? "suspended" : "active";
    if (nextStatus === "active") {
      await enforceCustomerShopCapacity(tx, uid, licenseSnap);
    }
    tx.update(licenseRef, {
      status: nextStatus,
      plan,
      trial: plan === "trial-5-days",
      expiresAt,
      renewedBy: actor,
      renewedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
  });
  await db.collection("platformAuditLogs").add({
    action: "company_shop_expiry_updated",
    targetUid: uid,
    targetEmail: target.email || "",
    expiresAt,
    plan,
    resultingStatus: nextStatus,
    actor,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, uid, expiresOn, plan, status: nextStatus };
});

exports.recordCompanyPayment = functions.https.onCall(async (data, context) => {
  const actor = requireAdmin(context);
  const uid = String(data.uid || "").trim();
  const amount = Number(data.amount);
  const receivedOn = String(data.receivedOn || "").trim();
  const method = String(data.method || "other").trim().slice(0, 30);
  const reference = String(data.reference || "").trim().slice(0, 120);
  const note = String(data.note || "").trim().slice(0, 500);
  if (!uid || uid.length > 128 || !Number.isSafeInteger(amount) || amount < 1 || amount > 100000000) {
    throw new functions.https.HttpsError("invalid-argument", "ဆိုင်အကောင့် သို့မဟုတ် ငွေပမာဏ မမှန်ပါ။");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedOn)) {
    throw new functions.https.HttpsError("invalid-argument", "ငွေလက်ခံရက် မမှန်ပါ။");
  }
  const paidAtDate = new Date(receivedOn + "T12:00:00.000+06:30");
  if (!Number.isFinite(paidAtDate.getTime()) || paidAtDate.getTime() > Date.now() + 86400000) {
    throw new functions.https.HttpsError("invalid-argument", "ငွေလက်ခံရက်ကို စစ်ဆေးပါ။");
  }
  const licenseSnap = await db.collection("licenses").doc(uid).get();
  if (!licenseSnap.exists) {
    throw new functions.https.HttpsError("not-found", "ဆိုင် License မတွေ့ပါ။");
  }
  const user = await admin.auth().getUser(uid);
  const license = licenseSnap.data() || {};
  const ref = await db.collection("platformPaymentLedger").add({
    uid,
    email: String(user.email || license.email || ""),
    shopName: String(license.shopName || ""),
    amountMmk: amount,
    currency: "MMK",
    method,
    reference,
    note,
    receivedAt: admin.firestore.Timestamp.fromDate(paidAtDate),
    recordedBy: actor,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  await db.collection("platformAuditLogs").add({
    action: "company_payment_manually_recorded",
    paymentId: ref.id,
    targetUid: uid,
    amountMmk: amount,
    actor,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, paymentId: ref.id };
});

exports.listCompanyPayments = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const requested = Number(data.limit || 100);
  const limit = Number.isInteger(requested) ? Math.min(200, Math.max(1, requested)) : 100;
  const snap = await db.collection("platformPaymentLedger")
    .orderBy("receivedAt", "desc").limit(limit).get();
  return {
    payments: snap.docs.map(doc => {
      const x = doc.data() || {};
      return {
        id: doc.id,
        uid: String(x.uid || ""),
        email: String(x.email || ""),
        shopName: String(x.shopName || ""),
        amountMmk: Number(x.amountMmk || 0),
        method: String(x.method || ""),
        reference: String(x.reference || ""),
        note: String(x.note || ""),
        receivedAt: x.receivedAt && x.receivedAt.toDate
          ? x.receivedAt.toDate().toISOString() : ""
      };
    })
  };
});

exports.listCompanyAuditLogs = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const requested = Number(data.limit || 50);
  const limit = Number.isInteger(requested) ? Math.min(100, Math.max(1, requested)) : 50;
  const snap = await db.collection("platformAuditLogs")
    .orderBy("createdAt", "desc").limit(limit).get();
  return {
    logs: snap.docs.map(doc => {
      const x = doc.data() || {};
      return {
        id: doc.id,
        action: String(x.action || ""),
        targetUid: String(x.targetUid || ""),
        targetEmail: String(x.targetEmail || ""),
        shopName: String(x.shopName || ""),
        actor: String(x.actor || ""),
        createdAt: x.createdAt && x.createdAt.toDate
          ? x.createdAt.toDate().toISOString() : ""
      };
    })
  };
});

exports.createCompanyRelease = functions.https.onCall(async (data, context) => {
  const actor = requireAdmin(context);
  const version = String(data.version || "").trim().slice(0, 40);
  const build = String(data.build || "").trim().slice(0, 80);
  const downloadUrl = String(data.downloadUrl || "").trim();
  const notes = String(data.notes || "").trim().slice(0, 2000);
  const required = data.required === true;
  if (!/^[0-9A-Za-z][0-9A-Za-z._+-]{0,39}$/.test(version) ||
      !/^https:\/\/\S+$/i.test(downloadUrl) || notes.length < 2) {
    throw new functions.https.HttpsError("invalid-argument", "Version၊ HTTPS Download Link နှင့် Release Notes လိုအပ်သည်။");
  }
  const parsedUrl = new URL(downloadUrl);
  if (!["https:"].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
    throw new functions.https.HttpsError("invalid-argument", "APK Download Link သည် လုံခြုံသော HTTPS URL ဖြစ်ရမည်။");
  }
  const duplicate = await db.collection("platformReleases").where("version", "==", version).limit(1).get();
  if (!duplicate.empty) {
    throw new functions.https.HttpsError("already-exists", "ဤ Version ကို ထည့်သွင်းပြီးဖြစ်သည်။");
  }
  const ref = await db.collection("platformReleases").add({
    version,
    build,
    downloadUrl,
    notes,
    required,
    status: "draft",
    createdBy: actor,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  await db.collection("platformAuditLogs").add({
    action: "company_release_created",
    releaseId: ref.id,
    version,
    actor,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, releaseId: ref.id };
});

exports.listCompanyReleases = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const snap = await db.collection("platformReleases")
    .orderBy("createdAt", "desc").limit(50).get();
  return {
    releases: snap.docs.map(doc => {
      const x = doc.data() || {};
      return {
        id: doc.id,
        version: String(x.version || ""),
        build: String(x.build || ""),
        downloadUrl: String(x.downloadUrl || ""),
        notes: String(x.notes || ""),
        required: x.required === true,
        status: String(x.status || "draft"),
        createdAt: x.createdAt && x.createdAt.toDate
          ? x.createdAt.toDate().toISOString() : ""
      };
    })
  };
});

exports.createShopSupportTicket = functions.https.onCall(async (data, context) => {
  const identity = await workspaceIdentity(context);
  await verifyWorkspaceMember(context, identity);
  const shopId = identity.shopId;
  const title = String(data.title || "").trim().slice(0, 120);
  const message = String(data.message || "").trim().slice(0, 2000);
  const category = String(data.category || "general").trim().slice(0, 40);
  const reportId = String(data.reportId || "").trim().slice(0, 80);
  const appVersion = String(data.appVersion || "").trim().slice(0, 80);
  const role = String(data.role || identity.role || "").trim().slice(0, 24);
  const lastAction = String(data.lastAction || "").trim().slice(0, 200);
  const device = String(data.device || "").trim().slice(0, 500);
  const online = data.online === true;
  const persistenceEnabled = data.persistenceEnabled === true;
  const recentErrors = Array.isArray(data.recentErrors)
    ? data.recentErrors.slice(-10).map(item => ({
        at: String(item?.at || "").slice(0, 40),
        source: String(item?.source || "").slice(0, 80),
        message: String(item?.message || "").slice(0, 500)
      }))
    : [];
  if (title.length < 3 || message.length < 5) {
    throw new functions.https.HttpsError("invalid-argument", "ပြဿနာခေါင်းစဉ်နှင့် အသေးစိတ်ကို ထည့်ပါ။");
  }
  const license = await db.collection("licenses").doc(shopId).get();
  const lic = license.data() || {};
  const collection = db.collection("companySupportTickets");
  const safeId = /^[A-Za-z0-9_-]{6,80}$/.test(reportId) ? "diag_" + reportId : "";
  const ref = safeId ? collection.doc(safeId) : collection.doc();
  const created = await db.runTransaction(async tx => {
    const previous = await tx.get(ref);
    if (previous.exists) return false;
    tx.create(ref, {
      shopId,
      shopName: String(lic.shopName || ""),
      email: String(context.auth.token.email || ""),
      actorUid: context.auth.uid,
      role,
      category,
      title,
      message,
      reportId: reportId || null,
      appVersion,
      lastAction,
      device,
      online,
      persistenceEnabled,
      recentErrors,
      status: "open",
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return true;
  });
  if (created) {
    await db.collection("platformAuditLogs").add({
      action: "shop_support_ticket_created",
      ticketId: ref.id, targetUid: shopId, targetEmail: String(context.auth.token.email || ""),
      shopName: String(lic.shopName || ""), actor: String(context.auth.token.email || ""),
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
  }
  return { ok: true, ticketId: ref.id, alreadyReceived: !created };
});

exports.listCompanySupportTickets = functions.https.onCall(async (data, context) => {
  requireAdmin(context);
  const snap = await db.collection("companySupportTickets")
    .orderBy("createdAt", "desc").limit(100).get();
  return {
    tickets: snap.docs.map(doc => {
      const x = doc.data() || {};
      return {
        id: doc.id,
        shopId: String(x.shopId || ""),
        shopName: String(x.shopName || ""),
        email: String(x.email || ""),
        category: String(x.category || ""),
        title: String(x.title || ""),
        message: String(x.message || ""),
        status: String(x.status || "open"),
        supportNote: String(x.supportNote || ""),
        appVersion: String(x.appVersion || ""),
        role: String(x.role || ""),
        lastAction: String(x.lastAction || ""),
        device: String(x.device || ""),
        online: x.online === true,
        persistenceEnabled: x.persistenceEnabled === true,
        recentErrors: Array.isArray(x.recentErrors) ? x.recentErrors.slice(-10) : [],
        createdAt: x.createdAt && x.createdAt.toDate
          ? x.createdAt.toDate().toISOString() : ""
      };
    })
  };
});

exports.updateCompanySupportTicket = functions.https.onCall(async (data, context) => {
  const actor = requireAdmin(context);
  const ticketId = String(data.ticketId || "").trim();
  const status = String(data.status || "").trim();
  const supportNote = String(data.supportNote || "").trim().slice(0, 1000);
  const allowed = new Set(["open", "in_progress", "resolved", "closed"]);
  if (!ticketId || ticketId.length > 150 || !allowed.has(status)) {
    throw new functions.https.HttpsError("invalid-argument", "Ticket အခြေအနေ မမှန်ပါ။");
  }
  const ref = db.collection("companySupportTickets").doc(ticketId);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      throw new functions.https.HttpsError("not-found", "Support Ticket မတွေ့ပါ။");
    }
    tx.update(ref, {
      status,
      supportNote,
      updatedBy: actor,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
  });
  await db.collection("platformAuditLogs").add({
    action: "company_support_ticket_updated",
    ticketId,
    status,
    actor,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, ticketId, status };
});


exports.setCompanyReleaseStatus = functions.https.onCall(async (data, context) => {
  const actor = requireAdmin(context);
  const releaseId = String(data.releaseId || "").trim();
  const status = String(data.status || "").trim();
  if (!releaseId || releaseId.length > 150 ||
      !["draft", "published", "archived"].includes(status)) {
    throw new functions.https.HttpsError("invalid-argument", "Release ID သို့မဟုတ် Status မမှန်ပါ။");
  }
  const ref = db.collection("platformReleases").doc(releaseId);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      throw new functions.https.HttpsError("not-found", "Release မတွေ့ပါ။");
    }
    tx.update(ref, {
      status,
      updatedBy: actor,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
  });
  await db.collection("platformAuditLogs").add({
    action: "company_release_status_changed",
    releaseId,
    status,
    actor,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, releaseId, status };
});


// Branch management is tenant-scoped and always uses the shop's verified
// owner/manager identity. Branches are stored outside user UID paths.
async function requireBranchManager(context) {
  const identity = await workspaceIdentity(context);
  await verifyWorkspaceMember(context, identity);
  if (!["owner", "manager"].includes(identity.role)) {
    throw new functions.https.HttpsError("permission-denied", "ဆိုင်ခွဲစီမံခန့်ခွဲခွင့်သည် ဆိုင်ရှင်/မန်နေဂျာတွင်သာ ရှိသည်။");
  }
  return identity;
}

function cleanBranchCode(value) {
  return String(value || "").trim().toUpperCase();
}

function validateBranchInput(data) {
  const code = cleanBranchCode(data.code);
  const name = String(data.name || "").trim();
  const address = String(data.address || "").trim();
  const phone = String(data.phone || "").trim();
  if (!/^[A-Z0-9][A-Z0-9_-]{0,19}$/.test(code)) {
    throw new functions.https.HttpsError("invalid-argument", "ဆိုင်ခွဲ Code ကို A-Z, 0-9, - နှင့် _ သုံးပြီး ၂၀ လုံးအတွင်း ထည့်ပါ။");
  }
  if (name.length < 2 || name.length > 100 || address.length > 250 || phone.length > 40) {
    throw new functions.https.HttpsError("invalid-argument", "ဆိုင်ခွဲအမည်/လိပ်စာ/ဖုန်း အချက်အလက်ကို စစ်ဆေးပါ။");
  }
  return { code, name, address, phone };
}

exports.listShopBranches = functions.https.onCall(async (data, context) => {
  const identity = await workspaceIdentity(context);
  await verifyWorkspaceMember(context, identity);
  const branches = db.collection("shops").doc(identity.shopId).collection("branches");
  const mainRef = branches.doc("MAIN");
  await db.runTransaction(async tx => {
    const current = await tx.get(mainRef);
    if (!current.exists) {
      tx.create(mainRef, {
        code: "MAIN", name: "ပင်မဆိုင်", address: "", phone: "",
        status: "active", isPrimary: true,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        createdBy: context.auth.uid
      });
    }
  });
  const snap = await branches.orderBy("code", "asc").limit(50).get();
  return {
    branches: snap.docs.map(doc => {
      const x = doc.data() || {};
      return {
        id: doc.id, code: String(x.code || doc.id), name: String(x.name || ""),
        address: String(x.address || ""), phone: String(x.phone || ""),
        status: String(x.status || "active"), isPrimary: x.isPrimary === true,
        createdAt: x.createdAt?.toDate ? x.createdAt.toDate().toISOString() : ""
      };
    })
  };
});

exports.createShopBranch = functions.https.onCall(async (data, context) => {
  const identity = await requireBranchManager(context);
  const input = validateBranchInput(data || {});
  if (input.code === "MAIN") {
    throw new functions.https.HttpsError("already-exists", "MAIN Code ကို ပင်မဆိုင်အတွက် သီးသန့်ထားသည်။");
  }
  const root = db.collection("shops").doc(identity.shopId).collection("branches");
  const ref = root.doc(input.code);
  await db.runTransaction(async tx => {
    const [existing, all] = await Promise.all([tx.get(ref), tx.get(root)]);
    if (existing.exists) throw new functions.https.HttpsError("already-exists", "ဤဆိုင်ခွဲ Code ရှိပြီးသားဖြစ်သည်။");
    if (all.size >= 50) throw new functions.https.HttpsError("resource-exhausted", "ဆိုင်ခွဲအများဆုံး ၅၀ ခုအထိသာ ဖန်တီးနိုင်သည်။");
    tx.create(ref, {
      ...input, status: "active", isPrimary: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      createdBy: context.auth.uid
    });
  });
  await db.collection("shops").doc(identity.shopId).collection("audit")
    .add({ action: "branch.create", branchId: ref.id, ...input,
      actorUid: context.auth.uid, actorEmail: context.auth.token.email || "",
      createdAt: admin.firestore.FieldValue.serverTimestamp() });
  return { ok: true, branchId: ref.id, ...input, status: "active" };
});

exports.updateShopBranch = functions.https.onCall(async (data, context) => {
  const identity = await requireBranchManager(context);
  const branchId = cleanBranchCode(data.branchId);
  if (!branchId || !/^[A-Z0-9][A-Z0-9_-]{0,19}$/.test(branchId)) {
    throw new functions.https.HttpsError("invalid-argument", "ဆိုင်ခွဲ Code မမှန်ပါ။");
  }
  const input = validateBranchInput({ ...data, code: branchId });
  const ref = db.collection("shops").doc(identity.shopId).collection("branches").doc(branchId);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new functions.https.HttpsError("not-found", "ဆိုင်ခွဲ မတွေ့ပါ။");
    tx.update(ref, {
      name: input.name, address: input.address, phone: input.phone,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedBy: context.auth.uid
    });
  });
  await db.collection("shops").doc(identity.shopId).collection("audit")
    .add({ action: "branch.update", branchId, ...input,
      actorUid: context.auth.uid, actorEmail: context.auth.token.email || "",
      createdAt: admin.firestore.FieldValue.serverTimestamp() });
  return { ok: true, branchId, ...input };
});

exports.setShopBranchStatus = functions.https.onCall(async (data, context) => {
  const identity = await requireBranchManager(context);
  const branchId = cleanBranchCode(data.branchId);
  const status = String(data.status || "").trim().toLowerCase();
  if (!branchId || !["active", "suspended"].includes(status)) {
    throw new functions.https.HttpsError("invalid-argument", "ဆိုင်ခွဲ Code သို့မဟုတ် Status မမှန်ပါ။");
  }
  if (branchId === "MAIN" && status !== "active") {
    throw new functions.https.HttpsError("failed-precondition", "ပင်မဆိုင် MAIN ကို ပိတ်၍မရပါ။");
  }
  const ref = db.collection("shops").doc(identity.shopId).collection("branches").doc(branchId);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new functions.https.HttpsError("not-found", "ဆိုင်ခွဲ မတွေ့ပါ။");
    tx.update(ref, {
      status, updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedBy: context.auth.uid
    });
  });
  await db.collection("shops").doc(identity.shopId).collection("audit")
    .add({ action: "branch.status", branchId, status,
      actorUid: context.auth.uid, actorEmail: context.auth.token.email || "",
      createdAt: admin.firestore.FieldValue.serverTimestamp() });
  return { ok: true, branchId, status };
});


// Near-real-time POS change signal. Clients subscribe to one small revision
// document instead of opening an unbounded listener on every sales row.
exports.publishShopPosRealtimeRevision = functions.firestore
  .document("shops/{shopId}/pos/{collection}/records/{documentId}")
  .onWrite(async (change, context) => {
    const shopId = String(context.params.shopId || "");
    const collection = String(context.params.collection || "");
    const supported = new Set([
      "products", "sales", "purchases", "people", "expenses",
      "payments", "refunds", "stocktakes", "stockMovements",
      "cashClosings", "auditLogs", "settings", "productCosts", "saleCosts"
    ]);
    if (!shopId || !supported.has(collection)) return null;
    const ref = db.collection("shops").doc(shopId).collection("posMeta").doc("sync");
    const changeType = !change.before.exists ? "created" : !change.after.exists ? "deleted" : "updated";
    await ref.set({
      revision: admin.firestore.FieldValue.increment(1),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      lastCollection: collection,
      lastChangeType: changeType
    }, { merge: true });
    return null;
  });


// Keep branch and staff-control changes on the same low-payload realtime feed.
exports.publishShopBranchRealtimeRevision = functions.firestore
  .document("shops/{shopId}/branches/{branchId}")
  .onWrite(async (change, context) => {
    const shopId = String(context.params.shopId || "");
    if (!shopId) return null;
    await db.collection("shops").doc(shopId).collection("posMeta").doc("sync").set({
      revision: admin.firestore.FieldValue.increment(1),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      lastCollection: "branches",
      lastChangeType: !change.before.exists ? "created" : !change.after.exists ? "deleted" : "updated"
    }, { merge: true });
    return null;
  });

exports.publishShopMemberRealtimeRevision = functions.firestore
  .document("shopMembers/{memberUid}")
  .onWrite(async (change, context) => {
    const before = change.before.exists ? (change.before.data() || {}) : {};
    const after = change.after.exists ? (change.after.data() || {}) : {};
    const shopId = String(after.shopId || before.shopId || "");
    if (!shopId) return null;
    await db.collection("shops").doc(shopId).collection("posMeta").doc("sync").set({
      revision: admin.firestore.FieldValue.increment(1),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      lastCollection: "shopMembers",
      lastChangeType: !change.before.exists ? "created" : !change.after.exists ? "deleted" : "updated"
    }, { merge: true });
    return null;
  });


// Edit only non-identity shop profile fields from the Platform Owner APK.
// Primary Gmail / UID / custom claims are immutable here to protect Google login.
exports.updateShopAccountProfile = functions.https.onCall(async (data, context) => {
  const actor = requireAdmin(context);
  const uid = String(data.uid || "").trim();
  const shopName = String(data.shopName || "").trim();
  const industryType = String(data.industryType || "").trim().toLowerCase();
  const allowedIndustryTypes = new Set([
    "general","grocery","hardware","electronics","mobile","gold","restaurant",
    "cosmetics","fashion","auto_parts","pharmacy","construction","wholesale",
    "beauty","hotel","laundry","stationery","online","other"
  ]);
  if (!uid || uid.length > 128 || uid === context.auth.uid) {
    throw new functions.https.HttpsError("invalid-argument", "ဆိုင်အကောင့် ID မမှန်ပါ။");
  }
  if (shopName.length < 2 || shopName.length > 100 || !allowedIndustryTypes.has(industryType)) {
    throw new functions.https.HttpsError("invalid-argument", "ဆိုင်အမည် သို့မဟုတ် လုပ်ငန်းအမျိုးအစားကို စစ်ဆေးပါ။");
  }
  const account = await admin.auth().getUser(uid);
  if (String(account.email || "").trim().toLowerCase() === OWNER_EMAIL ||
      account.customClaims?.platformAdmin === true) {
    throw new functions.https.HttpsError("permission-denied", "Platform Owner အကောင့်ကို ဆိုင်စာရင်းအဖြစ် ပြင်၍မရပါ။");
  }
  const ref = db.collection("licenses").doc(uid);
  let previous = null;
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new functions.https.HttpsError("not-found", "ဆိုင် License မတွေ့ပါ။");
    previous = snap.data() || {};
    tx.update(ref, {
      shopName, industryType,
      profileUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
      profileUpdatedBy: actor,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
  });
  await db.collection("platformAuditLogs").add({
    action: "company_shop_profile_updated",
    targetUid: uid, targetEmail: String(account.email || previous?.email || ""),
    shopName, industryType, previousShopName: String(previous?.shopName || ""),
    previousIndustryType: String(previous?.industryType || ""), actor,
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  return { ok: true, uid, shopName, industryType };
});


// Shop profile and single base-currency configuration.
// Existing MMK records are never reinterpreted: changing MMK/CNY is allowed
// only before the first product, sale or purchase exists in the tenant.
exports.updateShopProfile = functions.https.onCall(async (data, context) => {
  const identity = await workspaceIdentity(context);
  await verifyWorkspaceMember(context, identity);
  if (!["owner", "manager"].includes(identity.role)) {
    throw new functions.https.HttpsError("permission-denied", "ဆိုင်အချက်အလက်ပြင်ခွင့် မရှိပါ။");
  }

  const shopName = String(data.shopName || "").trim();
  const address = String(data.address || "").trim();
  const phone = String(data.phone || "").trim();
  const currencyCode = String(data.currencyCode || "MMK").trim().toUpperCase();
  const rateRaw = data.cnyToMmk === null || data.cnyToMmk === undefined || data.cnyToMmk === ""
    ? 0 : Number(data.cnyToMmk);

  if (shopName.length < 2 || shopName.length > 100 || address.length > 250 || phone.length > 40) {
    throw new functions.https.HttpsError("invalid-argument", "ဆိုင်အမည်၊ လိပ်စာနှင့် ဖုန်းနံပါတ်ကို စစ်ဆေးပါ။");
  }
  if (!["MMK", "CNY"].includes(currencyCode)) {
    throw new functions.https.HttpsError("invalid-argument", "အခြေခံငွေကြေးကို MMK သို့မဟုတ် CNY ရွေးပါ။");
  }
  if (!Number.isFinite(rateRaw) || rateRaw < 0 || rateRaw > 100000000) {
    throw new functions.https.HttpsError("invalid-argument", "၁ CNY = MMK ညွှန်းနှုန်း မမှန်ပါ။");
  }
  if (currencyCode === "CNY" && rateRaw <= 0) {
    throw new functions.https.HttpsError("invalid-argument", "CNY သုံးမည်ဆိုပါက ၁ CNY = MMK ညွှန်းနှုန်းကို ကိုယ်တိုင်ထည့်ပါ။");
  }

  const profileRef = db.collection("shops").doc(identity.shopId)
    .collection("pos").doc("settings").collection("records").doc("shopProfile");
  const currentSnap = await profileRef.get();
  const current = currentSnap.data() || {};
  const requestedThemeId = data.themeId === undefined
    ? String(current.themeId || "black-gold")
    : String(data.themeId || "black-gold");
  if (!["blue-gold", "midnight-gold", "steel-blue", "black-gold"].includes(requestedThemeId)) {
    throw new functions.https.HttpsError("invalid-argument", "Theme ဒီဇိုင်း မမှန်ပါ။");
  }
  // Accept legacy profile payloads, but normalize all saved profiles to the current theme.
  const themeId = "black-gold";
  let logoPath = data.logoPath === undefined
    ? String(current.logoPath || "")
    : String(data.logoPath || "");
  const logoDataUrl = data.logoDataUrl === undefined
    ? String(current.logoDataUrl || "")
    : String(data.logoDataUrl || "");
  if (logoPath && logoPath !== ("shopBranding/" + identity.shopId + "/logo.jpg")) {
    throw new functions.https.HttpsError("invalid-argument", "ဆိုင် Logo path မမှန်ပါ။");
  }
  if (logoDataUrl && (logoDataUrl.length > 220000 ||
      !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(logoDataUrl))) {
    throw new functions.https.HttpsError("invalid-argument", "ဆိုင် Logo Data ပုံအရွယ်အစား သို့မဟုတ် ပုံစံ မမှန်ပါ။");
  }
  if (data.logoDataUrl !== undefined && logoDataUrl) logoPath = "";
  let receiptSettings = current.receiptSettings || null;
  if (data.receiptSettings !== undefined) {
    const raw = data.receiptSettings;
    if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
        Buffer.byteLength(JSON.stringify(raw), "utf8") > 12000) {
      throw new functions.https.HttpsError("invalid-argument", "ဘောင်ချာ Setting ပုံစံ/အရွယ်အစား မမှန်ပါ။");
    }
    const allowed = ["paper","width","height","margin","font","orientation","copies","autoCut","cutMode","feedLines","design","footer","shopName","address","phone","qr"];
    receiptSettings = {};
    for (const key of allowed) {
      if (raw[key] !== undefined) receiptSettings[key] = raw[key];
    }
    if (receiptSettings.paper !== undefined &&
        !["58mm","80mm","A5","A4","custom"].includes(String(receiptSettings.paper))) {
      throw new functions.https.HttpsError("invalid-argument", "ဘောင်ချာစာရွက်အရွယ်အစား မမှန်ပါ။");
    }
    if (receiptSettings.design !== undefined &&
        !["classic","modern","compact"].includes(String(receiptSettings.design))) {
      throw new functions.https.HttpsError("invalid-argument", "ဘောင်ချာဒီဇိုင်း မမှန်ပါ။");
    }
    if (receiptSettings.footer !== undefined &&
        (typeof receiptSettings.footer !== "string" || receiptSettings.footer.length > 180)) {
      throw new functions.https.HttpsError("invalid-argument", "ဘောင်ချာအောက်ခြေစာသား အရှည်ကန့်သတ်ချက် ကျော်နေသည်။");
    }
    if (receiptSettings.width !== undefined &&
        (!Number.isFinite(Number(receiptSettings.width)) || Number(receiptSettings.width) < 30 || Number(receiptSettings.width) > 300)) {
      throw new functions.https.HttpsError("invalid-argument", "ဘောင်ချာအကျယ် မမှန်ပါ။");
    }
    if (receiptSettings.height !== undefined &&
        (!Number.isFinite(Number(receiptSettings.height)) || Number(receiptSettings.height) < 0 || Number(receiptSettings.height) > 1000)) {
      throw new functions.https.HttpsError("invalid-argument", "ဘောင်ချာအမြင့် မမှန်ပါ။");
    }
    if (receiptSettings.margin !== undefined &&
        (!Number.isFinite(Number(receiptSettings.margin)) || Number(receiptSettings.margin) < 0 || Number(receiptSettings.margin) > 30)) {
      throw new functions.https.HttpsError("invalid-argument", "ဘောင်ချာအနားလွတ် မမှန်ပါ။");
    }
    if (receiptSettings.copies !== undefined &&
        (!Number.isInteger(Number(receiptSettings.copies)) || Number(receiptSettings.copies) < 1 || Number(receiptSettings.copies) > 5)) {
      throw new functions.https.HttpsError("invalid-argument", "ဘောင်ချာမိတ္တူအရေအတွက် မမှန်ပါ။");
    }
    if (receiptSettings.autoCut !== undefined && typeof receiptSettings.autoCut !== "boolean") {
      throw new functions.https.HttpsError("invalid-argument", "အလိုအလျောက် စက္ကူဖြတ်ခြင်း Setting မမှန်ပါ။");
    }
    if (receiptSettings.cutMode !== undefined &&
        !["full", "partial"].includes(String(receiptSettings.cutMode))) {
      throw new functions.https.HttpsError("invalid-argument", "စက္ကူဖြတ်တောက်ပုံ Setting မမှန်ပါ။");
    }
    if (receiptSettings.feedLines !== undefined &&
        (!Number.isInteger(Number(receiptSettings.feedLines)) || Number(receiptSettings.feedLines) < 0 || Number(receiptSettings.feedLines) > 8)) {
      throw new functions.https.HttpsError("invalid-argument", "စက္ကူရွှေ့တင်မှုလိုင်း အရေအတွက် မမှန်ပါ။");
    }
    if (receiptSettings.font !== undefined &&
        !["small", "normal", "large"].includes(String(receiptSettings.font))) {
      throw new functions.https.HttpsError("invalid-argument", "ဘောင်ချာစာလုံးအရွယ်အစား မမှန်ပါ။");
    }
    if (receiptSettings.orientation !== undefined &&
        !["portrait", "landscape"].includes(String(receiptSettings.orientation))) {
      throw new functions.https.HttpsError("invalid-argument", "ဘောင်ချာစာရွက်အနေအထား မမှန်ပါ။");
    }
    if (receiptSettings.qr !== undefined &&
        !["yes", "no"].includes(String(receiptSettings.qr))) {
      throw new functions.https.HttpsError("invalid-argument", "ဘောင်ချာ QR Setting မမှန်ပါ။");
    }
    for (const [key, max] of [["shopName",100],["address",250],["phone",40]]) {
      if (receiptSettings[key] !== undefined &&
          (typeof receiptSettings[key] !== "string" || receiptSettings[key].length > max)) {
        throw new functions.https.HttpsError("invalid-argument", "ဘောင်ချာဆိုင်အချက်အလက် မမှန်ပါ။");
      }
    }
  }
  const currentCurrency = String(current.currencyCode || "MMK").toUpperCase();
  const changingCurrency = currencyCode !== currentCurrency;

  if (identity.role !== "owner" &&
      (changingCurrency || rateRaw !== Number(current.cnyToMmk || 0))) {
    throw new functions.https.HttpsError("permission-denied", "အခြေခံငွေကြေးနှင့် ငွေလဲနှုန်းကို ဆိုင်ရှင်သာ ပြင်နိုင်သည်။");
  }

  let hasHistory = current.currencyLocked === true;
  if (!hasHistory) {
    const root = db.collection("shops").doc(identity.shopId).collection("pos");
    const [products, sales, purchases] = await Promise.all([
      root.doc("products").collection("records").limit(1).get(),
      root.doc("sales").collection("records").limit(1).get(),
      root.doc("purchases").collection("records").limit(1).get()
    ]);
    hasHistory = !products.empty || !sales.empty || !purchases.empty;
  }
  if (changingCurrency && hasHistory) {
    throw new functions.https.HttpsError(
      "failed-precondition",
      "ကုန်ပစ္စည်း၊ အရောင်း သို့မဟုတ် အဝယ်စာရင်း သိမ်းပြီးနောက် အခြေခံငွေကြေးကို ပြောင်း၍မရပါ။"
    );
  }

  const profile = {
    shopName, address, phone,
    themeId, logoPath, logoDataUrl, receiptSettings,
    currencyCode,
    cnyToMmk: rateRaw,
    currencyLocked: hasHistory || current.currencyLocked === true,
    currencySetAt: current.currencySetAt ||
      (changingCurrency ? admin.firestore.FieldValue.serverTimestamp() : null),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedBy: context.auth.uid
  };
  await profileRef.set(profile, { merge: true });

  const auditRef = db.collection("shops").doc(identity.shopId)
    .collection("pos").doc("auditLogs").collection("records").doc();
  await auditRef.set({
    action: changingCurrency ? "shop.currency.changed" : "shop.profile.updated",
    actorUid: context.auth.uid,
    actorEmail: String(context.auth.token.email || ""),
    details: {
      shopName, currencyCode, cnyToMmk: rateRaw,
      previousCurrencyCode: currentCurrency
    },
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });
  await db.collection("shops").doc(identity.shopId).collection("posMeta").doc("sync").set({
    revision: admin.firestore.FieldValue.increment(1),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    lastCollection: "settings",
    lastChangeType: "updated"
  }, { merge: true });

  return {
    ok: true, shopId: identity.shopId, shopName,
    currencyCode, cnyToMmk: rateRaw,
    currencyLocked: profile.currencyLocked
  };
});


// Lock the shop's base currency after the first product, sale or purchase is
// stored. Legacy profiles without a currency code are treated as MMK.
exports.lockShopCurrencyOnFirstRecord = functions.firestore
  .document("shops/{shopId}/pos/{collection}/records/{documentId}")
  .onCreate(async (snapshot, context) => {
    const collection = String(context.params.collection || "");
    if (!["products", "sales", "purchases"].includes(collection)) return null;
    const shopId = String(context.params.shopId || "");
    if (!shopId) return null;
    const ref = db.collection("shops").doc(shopId)
      .collection("pos").doc("settings").collection("records").doc("shopProfile");
    await db.runTransaction(async tx => {
      const current = await tx.get(ref);
      const profile = current.data() || {};
      tx.set(ref, {
        currencyCode: String(profile.currencyCode || "MMK").toUpperCase() === "CNY" ? "CNY" : "MMK",
        cnyToMmk: Number(profile.cnyToMmk || 0),
        currencyLocked: true,
        currencyLockedAt: profile.currencyLockedAt || admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
    });
    return null;
  });
