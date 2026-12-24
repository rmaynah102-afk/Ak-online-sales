const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');
const {
  doc,
  getDoc,
  getDocs,
  collection,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  Timestamp,
  serverTimestamp,
} = require('firebase/firestore');

const PROJECT_ID = 'demo-ak-sale-rules';
let testEnv;

function futureTimestamp(days = 30) {
  return Timestamp.fromMillis(Date.now() + days * 24 * 60 * 60 * 1000);
}

async function seedLicense(uid, days = 30) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), 'licenses', uid), {
      uid,
      status: 'active',
      expiresAt: futureTimestamp(days),
      plan: '30-days',
    });
  });
}

async function seedPrivateData(uid) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), 'users', uid, 'private', 'posData'), {
      marker: uid,
      updatedAt: Timestamp.now(),
    });
  });
}

describe('AK Sale Firestore security baseline', function () {
  this.timeout(30000);

  before(async () => {
    const rules = fs.readFileSync(path.join(__dirname, '..', '..', 'firestore.rules'), 'utf8');
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules },
    });
  });

  after(async () => {
    if (testEnv) await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  it('allows a licensed shop owner to create a sale-bound public invoice and anonymous token get only', async () => {
    await seedLicense('shop-a');
    const sale = {
      items: [{ productId: 'p1', name: 'Wire', qty: 2, priceType: 'retail', unit: 'လိပ်', price: 5000, total: 10000 }],
      subtotal: 10000, total: 10000, paid: 5000, due: 5000,
      customer: 'Customer One', payment: 'partial', createdAt: Timestamp.now(),
    };
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'shops/shop-a/pos/sales/records/sale-1'), sale);
    });
    const ownerDb = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com', email_verified: true,
    }).firestore();
    const tokenHash = 'a'.repeat(64);
    const invoice = {
      tokenHash, shopId: 'shop-a', saleId: 'sale-1',
      shopName: 'AK Hardware', shopAddress: 'Mandalay', shopPhone: '09999999999',
      customer: 'Customer One', cashier: 'Cashier', payment: 'partial',
      items: sale.items, subtotal: 10000, discount: 0, total: 10000,
      paid: 5000, due: 5000, createdAt: sale.createdAt,
      expiresAt: futureTimestamp(29), revoked: false,
    };
    await assertSucceeds(setDoc(doc(ownerDb, 'publicInvoices', tokenHash), invoice));
    const anonymous = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(anonymous, 'publicInvoices', tokenHash)));
    await assertFails(getDocs(collection(anonymous, 'publicInvoices')));
  });

  it('rejects forged public invoices that do not match the stored sale', async () => {
    await seedLicense('shop-a');
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'shops/shop-a/pos/sales/records/sale-1'), {
        items: [{ productId: 'p1', name: 'Wire', qty: 2, priceType: 'retail', unit: 'လိပ်', price: 5000, total: 10000 }],
        subtotal: 10000, total: 10000, paid: 10000, due: 0, createdAt: Timestamp.now(),
      });
    });
    const ownerDb = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com', email_verified: true,
    }).firestore();
    await assertFails(setDoc(doc(ownerDb, 'publicInvoices', 'b'.repeat(64)), {
      tokenHash: 'b'.repeat(64), shopId: 'shop-a', saleId: 'sale-1',
      shopName: 'AK Hardware', shopAddress: '', shopPhone: '', customer: 'Customer',
      cashier: 'Cashier', payment: 'cash',
      items: [{ productId: 'p1', name: 'Fake item', qty: 2, priceType: 'retail', unit: 'လိပ်', price: 5000, total: 10000 }],
      subtotal: 10000, discount: 0, total: 10000, paid: 10000, due: 0,
      createdAt: Timestamp.now(), expiresAt: futureTimestamp(29), revoked: false,
    }));
  });

  it('denies anonymous reads of expired or revoked public invoices', async () => {
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'publicInvoices', 'c'.repeat(64)), {
        tokenHash: 'c'.repeat(64), shopId: 'shop-a', saleId: 'sale-1',
        expiresAt: Timestamp.fromMillis(Date.now() - 60000), revoked: false,
      });
      await setDoc(doc(context.firestore(), 'publicInvoices', 'd'.repeat(64)), {
        tokenHash: 'd'.repeat(64), shopId: 'shop-a', saleId: 'sale-2',
        expiresAt: futureTimestamp(29), revoked: true,
      });
    });
    const anonymous = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anonymous, 'publicInvoices', 'c'.repeat(64))));
    await assertFails(getDoc(doc(anonymous, 'publicInvoices', 'd'.repeat(64))));
  });

  it('allows an authenticated user to check their own missing staff membership', async () => {
    const db = testEnv.authenticatedContext('new-user', {
      email: 'new-user@example.com', email_verified: true,
    }).firestore();
    await assertSucceeds(getDoc(doc(db, 'shopMembers', 'new-user')));
    await assertFails(getDoc(doc(db, 'shopMembers', 'another-user')));
  });

  it('denies anonymous access to private POS data', async () => {
    await seedPrivateData('shop-a');
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(db, 'users', 'shop-a', 'private', 'posData')));
  });

  it('allows an active licensed shop owner to access their own private POS data', async () => {
    await seedLicense('shop-a');
    await seedPrivateData('shop-a');
    const db = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com',
      email_verified: true,
    }).firestore();

    await assertSucceeds(getDoc(doc(db, 'users', 'shop-a', 'private', 'posData')));
    await assertSucceeds(setDoc(doc(db, 'users', 'shop-a', 'private', 'posData'), {
      marker: 'shop-a',
      updatedAt: Timestamp.now(),
    }));
  });

  it('denies access when the shop license is expired', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'licenses', 'shop-a'), {
        uid: 'shop-a',
        status: 'active',
        expiresAt: Timestamp.fromMillis(Date.now() - 60_000),
        plan: '30-days',
      });
      await setDoc(doc(context.firestore(), 'users', 'shop-a', 'private', 'posData'), {
        marker: 'shop-a',
      });
    });

    const db = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com',
      email_verified: true,
    }).firestore();
    await assertFails(getDoc(doc(db, 'users', 'shop-a', 'private', 'posData')));
  });

  it('prevents one shop from reading another shop private POS data', async () => {
    await seedLicense('shop-a');
    await seedLicense('shop-b');
    await seedPrivateData('shop-b');
    const db = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com',
      email_verified: true,
    }).firestore();
    await assertFails(getDoc(doc(db, 'users', 'shop-b', 'private', 'posData')));
  });

  it('prevents a customer from issuing or changing their own license', async () => {
    const db = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com',
      email_verified: true,
    }).firestore();
    const license = doc(db, 'licenses', 'shop-a');
    await assertFails(setDoc(license, {
      uid: 'shop-a',
      status: 'active',
      expiresAt: futureTimestamp(365),
      plan: '365-days',
    }));
  });

  it('requires a verified Gmail before creating a subscription access request', async () => {
    const unverified = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com', email_verified: false,
    }).firestore();
    const requestData = {
      uid: 'shop-a', email: 'shop-a@example.com', days: 30, status: 'pending',
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    };
    await assertFails(setDoc(doc(unverified, 'subscriptionAccessRequests', 'shop-a'), requestData));
    const verified = testEnv.authenticatedContext('shop-b', {
      email: 'shop-b@example.com', email_verified: true,
    }).firestore();
    await assertSucceeds(setDoc(doc(verified, 'subscriptionAccessRequests', 'shop-b'), {
      ...requestData, uid: 'shop-b', email: 'shop-b@example.com',
    }));
  });

  it('denies Platform Owner privileges when the verified email is not authenticated with Google', async () => {
    const passwordOwner = testEnv.authenticatedContext('platform-owner-password', {
      email: 'painglin102@gmail.com', email_verified: true,
      firebase: { sign_in_provider: 'password' },
    }).firestore();
    await assertFails(setDoc(doc(passwordOwner, 'platformMeta', 'shopCapacity'), {
      activeShopCount: 0, updatedAt: serverTimestamp(),
    }));
  });

  it('allows the Platform Owner to suspend and reactivate owner-managed licenses with an atomic capacity update', async () => {
    const ownerDb = testEnv.authenticatedContext('platform-owner-uid', {
      email: 'painglin102@gmail.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'licenses', 'google-shop-a'), {
        uid: 'google-shop-a', email: 'shop-a@example.com',
        status: 'active', plan: 'owner-managed', expiresAt: futureTimestamp(30),
      });
      await setDoc(doc(context.firestore(), 'platformMeta', 'shopCapacity'), {
        activeShopCount: 1, updatedAt: Timestamp.now(),
      });
    });

    const suspend = writeBatch(ownerDb);
    suspend.update(doc(ownerDb, 'licenses', 'google-shop-a'), { status: 'suspended' });
    suspend.update(doc(ownerDb, 'platformMeta', 'shopCapacity'), {
      activeShopCount: 0, updatedAt: serverTimestamp(),
    });
    await assertSucceeds(suspend.commit());

    const reactivate = writeBatch(ownerDb);
    reactivate.update(doc(ownerDb, 'licenses', 'google-shop-a'), { status: 'active' });
    reactivate.update(doc(ownerDb, 'platformMeta', 'shopCapacity'), {
      activeShopCount: 1, updatedAt: serverTimestamp(),
    });
    await assertSucceeds(reactivate.commit());

    await assertSucceeds(setDoc(doc(ownerDb,'licenses','google-shop-a'),{
      shopName:'Updated Hardware',industryType:'hardware',updatedAt:serverTimestamp()
    },{merge:true}));
    await assertFails(setDoc(doc(ownerDb,'licenses','google-shop-a'),{
      email:'changed@example.com',updatedAt:serverTimestamp()
    },{merge:true}));

    const shopDb = testEnv.authenticatedContext('google-shop-a', {
      email: 'shop-a@example.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    const unauthorized = writeBatch(shopDb);
    unauthorized.update(doc(shopDb, 'licenses', 'google-shop-a'), { status: 'suspended' });
    await assertFails(unauthorized.commit());
  });

  it('allows the Platform Owner to renew a suspended license and atomically restore active capacity', async () => {
    const ownerDb = testEnv.authenticatedContext('platform-owner-uid', {
      email: 'painglin102@gmail.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(),'licenses','suspended-shop'),{
        uid:'suspended-shop',status:'suspended',plan:'owner-managed',
        expiresAt:Timestamp.fromMillis(Date.now()-86400000),
      });
      await setDoc(doc(context.firestore(),'platformMeta','shopCapacity'),{
        activeShopCount:0,updatedAt:Timestamp.now(),
      });
    });
    const batch=writeBatch(ownerDb);
    batch.update(doc(ownerDb,'licenses','suspended-shop'),{
      status:'active',plan:'30-days',expiresAt:futureTimestamp(30),updatedAt:serverTimestamp(),
    });
    batch.update(doc(ownerDb,'platformMeta','shopCapacity'),{
      activeShopCount:1,updatedAt:serverTimestamp(),
    });
    await assertSucceeds(batch.commit());
  });

  it('allows the Platform Owner to issue a license with an atomic capacity increment', async () => {
    const db = testEnv.authenticatedContext('platform-owner-uid', {
      email: 'painglin102@gmail.com',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    const counter = doc(db, 'platformMeta', 'shopCapacity');
    await assertSucceeds(setDoc(counter, { activeShopCount: 0, updatedAt: serverTimestamp() }));
    const license = doc(db, 'licenses', 'shop-a');
    await assertFails(setDoc(license, {
      uid: 'shop-a', status: 'active', expiresAt: futureTimestamp(30), plan: '30-days',
    }));
    const batch = writeBatch(db);
    batch.set(license, {
      uid: 'shop-a', status: 'active', expiresAt: futureTimestamp(30), plan: '30-days',
    });
    batch.update(counter, {
      activeShopCount: 1, lastIssuedUid: 'shop-a', updatedAt: serverTimestamp(),
    });
    await assertSucceeds(batch.commit());
  });

  it('enforces the 10,000-shop rollout capacity limit and rejects a counter-only increment', async () => {
    const db = testEnv.authenticatedContext('platform-owner-uid', {
      email: 'painglin102@gmail.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    const counter = doc(db, 'platformMeta', 'shopCapacity');
    await assertSucceeds(setDoc(counter, { activeShopCount: 10000, updatedAt: serverTimestamp() }));
    await assertFails(setDoc(counter, {
      activeShopCount: 10001, lastIssuedUid: 'shop-10001', updatedAt: serverTimestamp(),
    }));
    await assertSucceeds(setDoc(counter, { activeShopCount: 9999, updatedAt: serverTimestamp() }));
    const batch = writeBatch(db);
    batch.set(doc(db, 'licenses', 'shop-101'), {
      uid: 'shop-101', status: 'active', expiresAt: futureTimestamp(30), plan: '30-days',
    });
    batch.update(counter, {
      activeShopCount: 101, lastIssuedUid: 'shop-101', updatedAt: serverTimestamp(),
    });
    await assertFails(batch.commit());
  });

  it('allows a Google shop owner with server-issued shop claims to read the active shop license', async () => {
    await seedLicense('shop-a');
    const owner = testEnv.authenticatedContext('owner-user-uid', {
      email: 'owner@example.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
      shopId: 'shop-a', shopRole: 'owner',
    }).firestore();
    await assertSucceeds(getDoc(doc(owner, 'licenses', 'shop-a')));
    await assertFails(getDoc(doc(owner, 'licenses', 'shop-b')));
  });

  it('allows a Google user to check their own missing owner invitation without exposing other invitations', async () => {
    const user = testEnv.authenticatedContext('new-owner-uid', {
      email: 'new-owner@example.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    await assertSucceeds(getDoc(doc(user, 'pendingOwnerInvites', 'new-owner@example.com')));
    await assertFails(getDoc(doc(user, 'pendingOwnerInvites', 'other-owner@example.com')));
  });

  it('allows the verified Platform Owner to invite one shop Gmail without a second owner Gmail', async () => {
    const ownerDb = testEnv.authenticatedContext('platform-owner-uid', {
      email: 'painglin102@gmail.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    await assertSucceeds(setDoc(doc(ownerDb, 'platformMeta', 'shopCapacity'), {
      activeShopCount: 0, updatedAt: serverTimestamp(),
    }));
    const email = 'single-owner@example.com';
    const invite = doc(ownerDb, 'pendingOwnerInvites', email);
    await assertSucceeds(setDoc(invite, {
      email,
      shopName: 'Single Owner Shop',
      industryType: 'hardware',
      status: 'pending',
      platformOwnerApproved: true,
      expiresAt: futureTimestamp(2),
      invitedBy: 'painglin102@gmail.com',
      updatedAt: serverTimestamp(),
    }));
    await assertSucceeds(getDoc(invite));
    await assertSucceeds(getDocs(collection(ownerDb, 'pendingOwnerInvites')));
    const stranger = testEnv.authenticatedContext('stranger', {
      email: 'stranger@example.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    await assertFails(setDoc(doc(stranger, 'pendingOwnerInvites', 'fake@example.com'), {
      email: 'fake@example.com', shopName: 'Fake Shop', industryType: 'hardware',
      status: 'pending', platformOwnerApproved: true, expiresAt: futureTimestamp(2),
      invitedBy: 'stranger@example.com', updatedAt: serverTimestamp(),
    }));
  });

  it('allows shop managers to access shop profile settings but denies cashiers', async () => {
    await seedLicense('shop-a');
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(),'shopMembers','manager-a'),{shopId:'shop-a',role:'manager',status:'active',merchantStaff:true});
      await setDoc(doc(context.firestore(),'shopMembers','cashier-a'),{shopId:'shop-a',role:'cashier',status:'active',merchantStaff:true});
    });
    const manager=testEnv.authenticatedContext('manager-a',{email:'manager-a@akstaff.app',email_verified:true}).firestore();
    await assertSucceeds(setDoc(doc(manager,'shops','shop-a','pos','settings','records','shopProfile'),{
      shopName:'Test Shop',address:'Mandalay',phone:'09',currencyCode:'MMK',currencyLocked:true,
      logoDataUrl:'data:image/jpeg;base64,Zm9v'
    }));
    await assertFails(setDoc(doc(manager,'shops','shop-a','pos','settings','records','shopProfile'),{
      currencyCode:'CNY',currencyLocked:true
    },{merge:true}));
    await assertFails(setDoc(doc(manager,'shops','shop-a','pos','settings','records','shopProfile'),{
      shopName:'Test Shop',logoDataUrl:'data:image/jpeg;base64,'+'A'.repeat(220001)
    },{merge:true}));
    const cashier=testEnv.authenticatedContext('cashier-a',{email:'cashier-a@akstaff.app',email_verified:true}).firestore();
    await assertSucceeds(getDoc(doc(cashier,'shops','shop-a','pos','settings','records','shopProfile')));
    await assertFails(setDoc(doc(cashier,'shops','shop-a','pos','settings','records','shopProfile'),{shopName:'No edit'}));
  });

  it('allows managers to create and update shop branches on Spark but denies cashiers', async () => {
    await seedLicense('shop-a');
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(),'shopMembers','manager-a'),{shopId:'shop-a',role:'manager',status:'active',merchantStaff:true});
      await setDoc(doc(context.firestore(),'shopMembers','cashier-a'),{shopId:'shop-a',role:'cashier',status:'active',merchantStaff:true});
    });
    const manager=testEnv.authenticatedContext('manager-a',{email:'manager-a@akstaff.app',email_verified:true}).firestore();
    const branch=doc(manager,'shops','shop-a','branches','BR01');
    await assertSucceeds(setDoc(branch,{
      code:'BR01',name:'Branch One',address:'Mandalay',phone:'09',status:'active',
      isPrimary:false,expiresAt:futureTimestamp(10),createdAt:serverTimestamp(),updatedAt:serverTimestamp(),createdBy:'manager-a'
    }));
    await assertSucceeds(setDoc(branch,{name:'Branch Updated',address:'Yangon',phone:'09',updatedAt:serverTimestamp(),updatedBy:'manager-a'},{merge:true}));
    const cashier=testEnv.authenticatedContext('cashier-a',{email:'cashier-a@akstaff.app',email_verified:true}).firestore();
    await assertSucceeds(getDoc(doc(cashier,'shops','shop-a','branches','BR01')));
    await assertFails(setDoc(doc(cashier,'shops','shop-a','branches','BR02'),{
      code:'BR02',name:'No Access',address:'',phone:'',status:'active',isPrimary:false,
      createdAt:serverTimestamp(),updatedAt:serverTimestamp(),createdBy:'cashier-a'
    }));
  });

  it('rejects sales assigned to an expired shop branch', async () => {
    await seedLicense('shop-a');
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(),'shopMembers','manager-a'),{shopId:'shop-a',role:'manager',status:'active',merchantStaff:true});
      await setDoc(doc(context.firestore(),'shops','shop-a','branches','OLD'),{
        code:'OLD',name:'Expired Branch',address:'',phone:'',status:'active',isPrimary:false,
        expiresAt:Timestamp.fromMillis(Date.now()-60_000),
        createdAt:Timestamp.now(),updatedAt:Timestamp.now(),createdBy:'manager-a'
      });
    });
    const manager=testEnv.authenticatedContext('manager-a',{email:'manager-a@akstaff.app',email_verified:true}).firestore();
    await assertFails(setDoc(doc(manager,'shops','shop-a','pos','sales','records','sale-expired-branch'),{
      branchId:'OLD',total:100,createdAt:serverTimestamp()
    }));
  });

  it('allows shop-scoped quotation sync for managers and cashiers', async () => {
    await seedLicense('shop-a');
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(),'shopMembers','manager-a'),{shopId:'shop-a',role:'manager',status:'active',merchantStaff:true});
      await setDoc(doc(context.firestore(),'shopMembers','cashier-a'),{shopId:'shop-a',role:'cashier',status:'active',merchantStaff:true});
    });
    const manager=testEnv.authenticatedContext('manager-a',{email:'manager-a@akstaff.app',email_verified:true}).firestore();
    const quote=doc(manager,'shops','shop-a','pos','quotations','records','QT-TEST');
    await assertSucceeds(setDoc(quote,{customer:'Test Customer',items:[{name:'Cable',qty:2,price:100,total:200}],total:200}));
    const cashier=testEnv.authenticatedContext('cashier-a',{email:'cashier-a@akstaff.app',email_verified:true}).firestore();
    await assertSucceeds(getDoc(doc(cashier,'shops','shop-a','pos','quotations','records','QT-TEST')));
    await assertSucceeds(setDoc(doc(cashier,'shops','shop-a','pos','quotations','records','QT-CASHIER'),{customer:'Walk-in',items:[],total:0}));
  });

  it('allows shop owner to read workspace metadata but denies direct workspace writes', async () => {
    await seedLicense('shop-a');
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'shops', 'shop-a', 'workspace', 'current'), {
        revision: 1,
      });
    });

    const db = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com',
      email_verified: true,
    }).firestore();
    await assertSucceeds(getDoc(doc(db, 'shops', 'shop-a', 'workspace', 'current')));
    await assertFails(setDoc(doc(db, 'shops', 'shop-a', 'workspace', 'current'), {
      revision: 2,
    }));
  });

  async function seedInvite(shopId, code, role = 'cashier', days = 1, slotId = '') {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'shopInvites', code), {
        shopId, role, email: 'staff-a@example.com', status: 'open', createdAt: Timestamp.now(),
        expiresAt: futureTimestamp(days), createdBy: shopId, ...(slotId ? {slotId} : {}),
      });
    });
  }

  async function claimInvite(staffUid, email, shopId, code, slot = 1, role = 'cashier') {
    const db = testEnv.authenticatedContext(staffUid, {
      email, email_verified: true,
    }).firestore();
    const slotId = shopId + '_' + slot;
    const batch = writeBatch(db);
    batch.set(doc(db, 'shopMembers', staffUid), {
      shopId, role, status: 'active', email, createdAt: serverTimestamp(),
      createdBy: shopId, inviteCode: code, slotId, canPrint: false,
    });
    batch.set(doc(db, 'shopStaffSlots', slotId), {
      shopId, uid: staffUid, slot, inviteCode: code, createdAt: serverTimestamp(),
    });
    batch.update(doc(db, 'shopInvites', code), {
      status: 'claimed', claimedBy: staffUid, claimedAt: serverTimestamp(),
    });
    await batch.commit();
    return db;
  }

  it('allows a shop owner to create and advance workspace revision metadata only', async () => {
    await seedLicense('shop-a');
    const ownerDb = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com', email_verified: true,
    }).firestore();
    const meta = doc(ownerDb, 'shops', 'shop-a', 'workspace', 'current');
    await assertSucceeds(setDoc(meta, { revision: 1, updatedAt: serverTimestamp() }));
    await assertSucceeds(setDoc(meta, { revision: 2, updatedAt: serverTimestamp() }));
    await assertFails(setDoc(meta, { revision: 4, updatedAt: serverTimestamp() }));
    const otherDb = testEnv.authenticatedContext('other-shop', {
      email: 'other@example.com', email_verified: true,
    }).firestore();
    await assertFails(getDoc(doc(otherDb, 'shops', 'shop-a', 'workspace', 'current')));
  });

  it('allows a licensed shop owner to create an invite and a verified code holder to read it', async () => {
    await seedLicense('shop-a');
    const ownerDb = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com', email_verified: true,
    }).firestore();
    const inviteRef = doc(ownerDb, 'shopInvites', 'ABCDEF0123456789ABCDEF0123456789');
    await assertSucceeds(setDoc(inviteRef, {
      shopId: 'shop-a', role: 'cashier', email: 'staff-a@example.com', status: 'open',
      createdAt: serverTimestamp(), expiresAt: futureTimestamp(1), createdBy: 'shop-a',
    }));
    const strangerDb = testEnv.authenticatedContext('random-user', {
      email: 'random@example.com', email_verified: true,
    }).firestore();
    await assertFails(getDoc(doc(strangerDb, 'shopInvites', 'ABCDEF0123456789ABCDEF0123456789')));
  });

  it('rejects an unverified Platform Owner from creating staff invites', async () => {
    const ownerDb = testEnv.authenticatedContext('platform-owner', {
      email: 'painglin102@gmail.com', email_verified: false,
    }).firestore();
    const inviteRef = doc(ownerDb, 'shopInvites', 'FEDCBA9876543210FEDCBA9876543210');
    await assertFails(setDoc(inviteRef, {
      shopId: 'platform-owner', role: 'cashier', email: 'staff-a@example.com', status: 'open',
      createdAt: serverTimestamp(), expiresAt: futureTimestamp(1), createdBy: 'platform-owner',
    }));
  });

  it('allows staff to claim a one-time invite atomically without custom claims', async () => {
    await seedLicense('shop-a');
    await seedInvite('shop-a', '0123456789ABCDEF0123456789ABCDEF');
    const db = await claimInvite('staff-a', 'staff-a@example.com', 'shop-a',
      '0123456789ABCDEF0123456789ABCDEF');
    await assertSucceeds(getDoc(doc(db, 'shopMembers', 'staff-a')));
    await assertSucceeds(getDoc(doc(db, 'shops', 'shop-a', 'workspace', 'current')));
  });

  it('binds a Google staff invite to the owner-reserved Firestore slot', async () => {
    await seedLicense('shop-a');
    await seedInvite('shop-a','ABABABABABABABABABABABABABABABAB','cashier',1,'shop-a_2');
    await assertFails(claimInvite('staff-wrong-slot','staff-a@example.com','shop-a',
      'ABABABABABABABABABABABABABABABAB',1));
    const db=await claimInvite('staff-right-slot','staff-a@example.com','shop-a',
      'ABABABABABABABABABABABABABABABAB',2);
    await assertSucceeds(getDoc(doc(db,'shopMembers','staff-right-slot')));
    await assertSucceeds(getDoc(doc(db,'shopStaffSlots','shop-a_2')));
  });

  it('denies reading an expired invite code', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'shopInvites', 'EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE'), {
        shopId: 'shop-a', role: 'cashier', email: 'staff-a@example.com', status: 'open',
        createdAt: Timestamp.now(),
        expiresAt: Timestamp.fromMillis(Date.now() - 60_000),
        createdBy: 'shop-a',
      });
    });
    const staffDb = testEnv.authenticatedContext('staff-a', {
      email: 'staff-a@example.com', email_verified: true,
    }).firestore();
    await assertFails(getDoc(doc(staffDb, 'shopInvites', 'EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE')));
  });

  it('prevents staff from changing their own role or deleting their membership', async () => {
    await seedLicense('shop-a');
    await seedInvite('shop-a', '0123456789ABCDEF0123456789ABCDEF');
    const db = await claimInvite('staff-a', 'staff-a@example.com', 'shop-a',
      '0123456789ABCDEF0123456789ABCDEF');
    await assertFails(setDoc(doc(db, 'shopMembers', 'staff-a'), {
      shopId: 'shop-a', role: 'manager', status: 'active',
      email: 'staff-a@example.com', createdAt: serverTimestamp(),
      createdBy: 'shop-a', inviteCode: '0123456789ABCDEF0123456789ABCDEF',
      slotId: 'shop-a_1', canPrint: true,
    }));
    await assertFails(deleteDoc(doc(db, 'shopMembers', 'staff-a')));
  });

  it('denies a second claim using an already claimed invite', async () => {
    await seedLicense('shop-a');
    await seedInvite('shop-a', '0123456789ABCDEF0123456789ABCDEF');
    await claimInvite('staff-a', 'staff-a@example.com', 'shop-a',
      '0123456789ABCDEF0123456789ABCDEF');
    await assertFails(claimInvite('staff-b', 'staff-b@example.com', 'shop-a',
      '0123456789ABCDEF0123456789ABCDEF', 2));
  });

  it('denies staff invite claims when the shop license is expired', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'licenses', 'shop-a'), {
        uid: 'shop-a', status: 'active',
        expiresAt: Timestamp.fromMillis(Date.now() - 60_000), plan: '30-days',
      });
      await setDoc(doc(context.firestore(), 'shopInvites', '0123456789ABCDEF0123456789ABCDEF'), {
        shopId: 'shop-a', role: 'cashier', email: 'staff-a@example.com', status: 'open',
        createdAt: Timestamp.now(), expiresAt: futureTimestamp(), createdBy: 'shop-a',
      });
    });
    await assertFails(claimInvite('staff-a', 'staff-a@example.com', 'shop-a',
      '0123456789ABCDEF0123456789ABCDEF'));
  });

  it('enforces the three staff slot maximum', async () => {
    await seedLicense('shop-a');
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      for (let n = 1; n <= 3; n++) {
        await setDoc(doc(db, 'shopStaffSlots', 'shop-a_' + n), {
          shopId: 'shop-a', uid: 'existing-' + n, slot: n,
          inviteCode: 'seed' + n, createdAt: Timestamp.now(),
        });
      }
    });
    const ownerDb = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com', email_verified: true,
    }).firestore();
    await assertFails(setDoc(doc(ownerDb, 'shopInvites', 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF'), {
      shopId: 'shop-a', role: 'cashier', email: 'staff-a@example.com', status: 'open',
      createdAt: serverTimestamp(), expiresAt: futureTimestamp(1), createdBy: 'shop-a',
    }));
  });

  it('denies unverified email and cross-tenant staff membership access', async () => {
    await seedLicense('shop-a');
    await seedLicense('shop-b');
    await seedInvite('shop-a', '0123456789ABCDEF0123456789ABCDEF');
    const unverified = testEnv.authenticatedContext('staff-a', {
      email: 'staff-a@example.com', email_verified: false,
    }).firestore();
    await assertFails(setDoc(doc(unverified, 'shopMembers', 'staff-a'), {
      shopId: 'shop-a', role: 'cashier', status: 'active',
      email: 'staff-a@example.com', createdAt: Timestamp.now(),
      createdBy: 'shop-a', inviteCode: '0123456789ABCDEF0123456789ABCDEF',
      slotId: 'shop-a_1', canPrint: false,
    }));
    const db = await claimInvite('staff-a', 'staff-a@example.com', 'shop-a',
      '0123456789ABCDEF0123456789ABCDEF');
    await assertFails(getDoc(doc(db, 'shopMembers', 'staff-b')));
    await assertFails(getDoc(doc(db, 'shops', 'shop-b', 'workspace', 'current')));
  });

  async function seedMember(uid, shopId, role, canPrint = false) {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'shopMembers', uid), {
        shopId, role, status: 'active', email: uid + '@example.com',
        createdAt: Timestamp.now(), createdBy: shopId,
        inviteCode: 'ABCDEF0123456789ABCDEF0123456789',
        slotId: shopId + '_1', canPrint,
      });
    });
  }

  it('allows the same shop-owner Google account to use two devices without a second Gmail', async () => {
    await seedLicense('shop-a');
    await seedPrivateData('shop-a');
    const phoneA = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    const phoneB = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    await assertSucceeds(getDoc(doc(phoneA, 'users', 'shop-a', 'private', 'posData')));
    await assertSucceeds(getDoc(doc(phoneB, 'users', 'shop-a', 'private', 'posData')));
  });

  it('allows the same Google staff account to use two devices under its existing shop membership', async () => {
    await seedLicense('shop-a');
    await seedMember('staff-a', 'shop-a', 'cashier');
    await testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'shops', 'shop-a', 'pos', 'sales', 'records', 'sale-1'), {
        total: 12000,
      });
    });
    const phoneA = testEnv.authenticatedContext('staff-a', {
      email: 'staff-a@example.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    const phoneB = testEnv.authenticatedContext('staff-a', {
      email: 'staff-a@example.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    await assertSucceeds(getDoc(doc(phoneA, 'shopMembers', 'staff-a')));
    await assertSucceeds(getDoc(doc(phoneB, 'shopMembers', 'staff-a')));
    await assertSucceeds(getDoc(doc(phoneA, 'shops', 'shop-a', 'pos', 'sales', 'records', 'sale-1')));
    await assertSucceeds(getDoc(doc(phoneB, 'shops', 'shop-a', 'pos', 'sales', 'records', 'sale-1')));
  });

  it('enforces cashier permissions on tenant-scoped POS collections', async () => {
    await seedLicense('shop-a');
    await seedMember('cashier-a', 'shop-a', 'cashier');
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'shops', 'shop-a', 'pos', 'products', 'records', 'p1'), {
        name: 'Hammer', retail: 5000,
      });
    });
    const db = testEnv.authenticatedContext('cashier-a', {
      email: 'cashier-a@example.com', email_verified: true,
    }).firestore();
    await assertSucceeds(getDoc(doc(db, 'shops', 'shop-a', 'pos', 'products', 'records', 'p1')));
    await assertFails(setDoc(doc(db, 'shops', 'shop-a', 'pos', 'products', 'records', 'p1'), { name: 'Hammer' }));
    await assertSucceeds(setDoc(doc(db, 'shops', 'shop-a', 'pos', 'sales', 'records', 's1'), { total: 1000 }));
    await assertFails(setDoc(doc(db, 'shops', 'shop-a', 'pos', 'expenses', 'records', 'e1'), { amount: 500 }));
    await assertFails(setDoc(doc(db, 'shops', 'shop-a', 'pos', 'settings', 'records', 'main'), { currency: 'MMK' }));
  });

  it('keeps product and sale costs hidden unless the owner explicitly enables staff cost visibility', async () => {
    await seedLicense('shop-a');
    await seedMember('cashier-a', 'shop-a', 'cashier');
    await seedMember('manager-a', 'shop-a', 'manager');
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const adminDb = context.firestore();
      await setDoc(doc(adminDb, 'shops', 'shop-a', 'pos', 'products', 'records', 'p1'), {
        name: 'Drill', retail: 20000, stock: 5,
      });
      await setDoc(doc(adminDb, 'shops', 'shop-a', 'pos', 'productCosts', 'records', 'p1'), {
        productId: 'p1', cost: 15000,
      });
      await setDoc(doc(adminDb, 'shops', 'shop-a', 'pos', 'sales', 'records', 's1'), { total: 20000 });
      await setDoc(doc(adminDb, 'shops', 'shop-a', 'pos', 'saleCosts', 'records', 's1'), {
        cost: 15000, profit: 5000,
      });
      await setDoc(doc(adminDb, 'shops', 'shop-a', 'pos', 'settings', 'records', 'shopProfile'), {
        staffCostVisible: false, staffStockListVisible: true, currencyLocked: false,
      });
    });
    const cashier = testEnv.authenticatedContext('cashier-a', {
      email: 'cashier-a@example.com', email_verified: true,
    }).firestore();
    const manager = testEnv.authenticatedContext('manager-a', {
      email: 'manager-a@example.com', email_verified: true,
    }).firestore();
    const owner = testEnv.authenticatedContext('shop-a', {
      email: 'owner@example.com', email_verified: true,
    }).firestore();
    await assertSucceeds(getDoc(doc(cashier, 'shops', 'shop-a', 'pos', 'products', 'records', 'p1')));
    await assertSucceeds(getDocs(collection(cashier, 'shops', 'shop-a', 'pos', 'products', 'records')));
    await assertSucceeds(getDoc(doc(cashier, 'shops', 'shop-a', 'pos', 'sales', 'records', 's1')));
    await assertFails(getDoc(doc(cashier, 'shops', 'shop-a', 'pos', 'productCosts', 'records', 'p1')));
    await assertFails(getDoc(doc(cashier, 'shops', 'shop-a', 'pos', 'saleCosts', 'records', 's1')));
    await assertFails(setDoc(doc(cashier, 'shops', 'shop-a', 'pos', 'saleCosts', 'records', 's2'), { cost: 15000, profit: 5000 }));
    await assertSucceeds(setDoc(doc(owner, 'shops', 'shop-a', 'pos', 'settings', 'records', 'shopProfile'), {
      staffCostVisible: true, staffStockListVisible: false,
    }, { merge: true }));
    await assertSucceeds(getDoc(doc(cashier, 'shops', 'shop-a', 'pos', 'productCosts', 'records', 'p1')));
    await assertSucceeds(getDoc(doc(cashier, 'shops', 'shop-a', 'pos', 'saleCosts', 'records', 's1')));
    await assertSucceeds(setDoc(doc(cashier, 'shops', 'shop-a', 'pos', 'saleCosts', 'records', 's2'), { cost: 15000, profit: 5000 }));
    await assertFails(updateDoc(doc(cashier, 'shops', 'shop-a', 'pos', 'saleCosts', 'records', 's2'), { profit: 999999 }));
    await assertFails(deleteDoc(doc(cashier, 'shops', 'shop-a', 'pos', 'saleCosts', 'records', 's2')));
    await assertSucceeds(setDoc(doc(owner, 'shops', 'shop-a', 'pos', 'settings', 'records', 'shopProfile'), {
      staffCostVisible: false,
    }, { merge: true }));
    await assertFails(getDoc(doc(cashier, 'shops', 'shop-a', 'pos', 'saleCosts', 'records', 's1')));
    await assertFails(setDoc(doc(manager, 'shops', 'shop-a', 'pos', 'settings', 'records', 'shopProfile'), {
      staffCostVisible: true,
    }, { merge: true }));
    await assertSucceeds(getDoc(doc(manager, 'shops', 'shop-a', 'pos', 'productCosts', 'records', 'p1')));
    await assertFails(setDoc(doc(manager, 'shops', 'shop-a', 'pos', 'products', 'records', 'p2'), {
      name: 'Saw', cost: 10000, retail: 14000,
    }));
  });

  it('allows manager inventory and expense writes but denies cross-tenant access', async () => {
    await seedLicense('shop-a');
    await seedLicense('shop-b');
    await seedMember('manager-a', 'shop-a', 'manager');
    const db = testEnv.authenticatedContext('manager-a', {
      email: 'manager-a@example.com', email_verified: true,
    }).firestore();
    await assertSucceeds(setDoc(doc(db, 'shops', 'shop-a', 'pos', 'products', 'records', 'p1'), { name: 'Hammer', stock: 0 }));
    await assertSucceeds(setDoc(doc(db, 'shops', 'shop-a', 'pos', 'expenses', 'records', 'e1'), { amount: 500 }));
    await assertFails(getDoc(doc(db, 'shops', 'shop-b', 'pos', 'products', 'records', 'p1')));
    await assertFails(setDoc(doc(db, 'shops', 'shop-a', 'pos', 'settings', 'records', 'main'), { currency: 'MMK' }));
  });


  it('restricts stocktake, refund and cash closing records to managers while recording cashier audit events', async () => {
    await seedLicense('shop-a');
    await seedMember('cashier-a', 'shop-a', 'cashier');
    await seedMember('manager-a', 'shop-a', 'manager');
    const cashier = testEnv.authenticatedContext('cashier-a', {
      email: 'cashier-a@example.com', email_verified: true,
    }).firestore();
    const manager = testEnv.authenticatedContext('manager-a', {
      email: 'manager-a@example.com', email_verified: true,
    }).firestore();
    const path = (db, name, id) => doc(db, 'shops', 'shop-a', 'pos', name, 'records', id);
    await assertSucceeds(setDoc(path(manager, 'stocktakes', 'st1'), { productId: 'p1', actualStock: 4 }));
    await assertSucceeds(getDoc(path(manager, 'stocktakes', 'st1')));
    await assertSucceeds(setDoc(path(manager, 'stockMovements', 'mv1'), { productId: 'p1', quantity: -1 }));
    await assertSucceeds(setDoc(path(manager, 'refunds', 'sale1'), { saleId: 'sale1', amount: 500 }));
    await assertSucceeds(setDoc(path(manager, 'cashClosings', '2026-12-17'), { expectedCash: 1000 }));
    await assertSucceeds(setDoc(path(manager, 'payments', 'pay1'), { saleId: 's1', amount: 200 }));
    await assertFails(setDoc(path(cashier, 'payments', 'pay2'), { saleId: 's1', amount: 200 }));
    await assertSucceeds(getDoc(path(cashier, 'payments', 'pay1')));
    await assertSucceeds(setDoc(path(cashier, 'auditLogs', 'audit1'), { action: 'sale.create' }));
    await assertSucceeds(setDoc(path(cashier, 'stockMovements', 'sale-out-1'), { type: 'SALE_OUT', quantity: -2, productId: 'p1' }));
    await assertFails(setDoc(path(cashier, 'stockMovements', 'fake-adjustment'), { type: 'STOCKTAKE', quantity: 2, productId: 'p1' }));
    await assertFails(getDoc(path(cashier, 'stocktakes', 'st1')));
    await assertFails(setDoc(path(cashier, 'stocktakes', 'st2'), { productId: 'p1' }));
    await assertFails(setDoc(path(cashier, 'refunds', 'sale2'), { saleId: 'sale2' }));
    await assertFails(setDoc(path(cashier, 'cashClosings', '2026-12-18'), { expectedCash: 1000 }));
    await assertFails(getDoc(path(cashier, 'auditLogs', 'audit1')));
    await assertSucceeds(getDoc(path(manager, 'auditLogs', 'audit1')));
  });

  it('allows shop staff to submit private diagnostic reports and limits report reading to managers', async () => {
    await seedLicense('shop-a');
    await seedLicense('shop-b');
    await seedMember('cashier-a', 'shop-a', 'cashier');
    await seedMember('manager-a', 'shop-a', 'manager');
    const cashier = testEnv.authenticatedContext('cashier-a', {
      email: 'cashier-a@example.com', email_verified: true,
    }).firestore();
    const manager = testEnv.authenticatedContext('manager-a', {
      email: 'manager-a@example.com', email_verified: true,
    }).firestore();
    const report = {
      reportId: 'diag-001', shopId: 'shop-a', userId: 'cashier-a',
      role: 'cashier', appVersion: 'v2.1.317-professional-808',
      timestampClient: new Date().toISOString(), description: 'Sale button did not respond',
      recentErrors: [{ source: 'javascript', message: 'test error' }],
      device: 'Android WebView', online: true, persistenceEnabled: true,
      lastAction: 'အရောင်းသိမ်းမည်', createdAt: Timestamp.now(), status: 'new',
    };
    const path = doc(cashier, 'shops', 'shop-a', 'pos', 'supportReports', 'records', 'diag-001');
    await assertSucceeds(setDoc(path, report));
    await assertFails(getDoc(path));
    await assertFails(setDoc(doc(cashier, 'shops', 'shop-b', 'pos', 'supportReports', 'records', 'diag-002'), {
      ...report, reportId: 'diag-002', shopId: 'shop-b',
    }));
    const managerPath = doc(manager, 'shops', 'shop-a', 'pos', 'supportReports', 'records', 'diag-001');
    await assertSucceeds(getDoc(managerPath));
    await assertFails(setDoc(doc(cashier, 'shops', 'shop-a', 'pos', 'supportReports', 'records', 'bad-id'), {
      ...report, reportId: 'not-the-document-id',
    }));
  });

  it('denies POS collection access to staff after shop license expiry', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'licenses', 'shop-a'), {
        uid: 'shop-a', status: 'active',
        expiresAt: Timestamp.fromMillis(Date.now() - 60_000), plan: '30-days',
      });
      await setDoc(doc(context.firestore(), 'shopMembers', 'cashier-a'), {
        shopId: 'shop-a', role: 'cashier', status: 'active',
        email: 'cashier-a@example.com', createdAt: Timestamp.now(),
        createdBy: 'shop-a', inviteCode: 'ABCDEF0123456789ABCDEF0123456789',
        slotId: 'shop-a_1', canPrint: false,
      });
    });
    const db = testEnv.authenticatedContext('cashier-a', {
      email: 'cashier-a@example.com', email_verified: true,
    }).firestore();
    await assertFails(getDoc(doc(db, 'shops', 'shop-a', 'pos', 'products', 'records', 'p1')));
    await assertFails(setDoc(doc(db, 'shops', 'shop-a', 'pos', 'sales', 'records', 's1'), { total: 1000 }));
  });

  it('allows shop owner to revoke a staff member and release their slot', async () => {
    await seedLicense('shop-a');
    await seedInvite('shop-a', '0123456789ABCDEF0123456789ABCDEF');
    await claimInvite('staff-a', 'staff-a@example.com', 'shop-a',
      '0123456789ABCDEF0123456789ABCDEF');
    const ownerDb = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com', email_verified: true,
    }).firestore();
    await assertSucceeds(deleteDoc(doc(ownerDb, 'shopMembers', 'staff-a')));
    await assertSucceeds(deleteDoc(doc(ownerDb, 'shopStaffSlots', 'shop-a_1')));
  });

  it('allows Merchant Code staff claims to read their shop license and cashier stock-only updates', async () => {
    await seedLicense('shop-a');
    await seedLicense('shop-b');
    await seedMember('merchant-cashier', 'shop-a', 'cashier');
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'shops', 'shop-a', 'pos', 'products', 'records', 'p1'), {
        name: 'Hammer', stock: 8, retail: 5000,
      });
    });
    const db = testEnv.authenticatedContext('merchant-cashier', {
      email: 'staff.abc@akstaff.app', email_verified: true,
    }).firestore();
    await assertSucceeds(getDoc(doc(db, 'licenses', 'shop-a')));
    await assertFails(getDoc(doc(db, 'licenses', 'shop-b')));
    await assertSucceeds(setDoc(doc(db, 'shops', 'shop-a', 'pos', 'products', 'records', 'p1'), {
      stock: 7,
    }, { merge: true }));
    await assertFails(setDoc(doc(db, 'shops', 'shop-a', 'pos', 'products', 'records', 'p1'), {
      retail: 4000,
    }, { merge: true }));
  });

  it('allows a secondary shop owner to manage staff and issue Google employee invites for the same shop', async () => {
    await seedLicense('shop-a');
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'shopMembers', 'co-owner-uid'), {
        shopId: 'shop-a', role: 'owner', status: 'active',
        email: 'co-owner@example.com', createdAt: Timestamp.now(),
      });
    });
    const ownerDb = testEnv.authenticatedContext('co-owner-uid', {
      email: 'co-owner@example.com', email_verified: true,
    }).firestore();
    await assertSucceeds(setDoc(doc(ownerDb, 'shopInvites', 'ACACACACACACACACACACACACACACACAC'), {
      shopId: 'shop-a', role: 'cashier', email: 'staff-co-owner@example.com',
      status: 'open', createdAt: serverTimestamp(), expiresAt: futureTimestamp(1),
      createdBy: 'co-owner-uid',
    }));
    const createdAt = Timestamp.now();
    const batch = writeBatch(ownerDb);
    batch.set(doc(ownerDb, 'shopMembers', 'staff-co-owner-001'), {
      shopId: 'shop-a', role: 'manager', status: 'active',
      email: 'staff.abcdef012345@akstaff.app', createdAt,
      createdBy: 'co-owner-uid', merchantStaff: true, name: 'Manager',
      merchantCodeHash: 'b'.repeat(64), slotId: 'shop-a_1', canPrint: false,
      expiresAt: futureTimestamp(3),
    });
    batch.set(doc(ownerDb, 'shopStaffSlots', 'shop-a_1'), {
      shopId: 'shop-a', uid: 'staff-co-owner-001', slot: 1,
      createdAt, merchantStaff: true, role: 'manager',
    });
    await assertSucceeds(batch.commit());
    const slot = await assertSucceeds(getDoc(doc(ownerDb, 'shopStaffSlots', 'shop-a_1')));
    assert.equal(slot.data().uid, 'staff-co-owner-001');
    const revoke = writeBatch(ownerDb);
    revoke.update(doc(ownerDb, 'shopMembers', 'staff-co-owner-001'), {
      status: 'suspended', revokedAt: Timestamp.now(),
    });
    revoke.delete(doc(ownerDb, 'shopStaffSlots', 'shop-a_1'));
    await assertSucceeds(revoke.commit());
  });

  it('supports Worker-created Merchant Code staff and owner slot probes without Firebase Functions', async () => {
    await seedLicense('shop-a');
    const ownerDb = testEnv.authenticatedContext('shop-a', {
      email: 'shop-a@example.com', email_verified: true,
    }).firestore();
    const emptySlot = await assertSucceeds(getDoc(doc(ownerDb, 'shopStaffSlots', 'shop-a_1')));
    assert.equal(emptySlot.exists(), false);
    const createdAt = Timestamp.now();
    const batch = writeBatch(ownerDb);
    batch.set(doc(ownerDb, 'shopMembers', 'staff-uid-001'), {
      shopId: 'shop-a', role: 'cashier', status: 'active',
      email: 'staff.0123456789ab@akstaff.app', createdAt,
      createdBy: 'shop-a', merchantStaff: true, name: 'Cashier One',
      merchantCodeHash: 'a'.repeat(64), slotId: 'shop-a_1', canPrint: false,
      expiresAt: futureTimestamp(3),
    });
    batch.set(doc(ownerDb, 'shopStaffSlots', 'shop-a_1'), {
      shopId: 'shop-a', uid: 'staff-uid-001', slot: 1,
      createdAt, merchantStaff: true, role: 'cashier',
    });
    await assertSucceeds(batch.commit());
    const staffDb = testEnv.authenticatedContext('staff-uid-001', {
      email: 'staff.0123456789ab@akstaff.app', email_verified: true,
    }).firestore();
    const member = await assertSucceeds(getDoc(doc(staffDb, 'shopMembers', 'staff-uid-001')));
    assert.equal(member.data().shopId, 'shop-a');
    assert.equal(member.data().merchantStaff, true);
    const suspend = writeBatch(ownerDb);
    suspend.update(doc(ownerDb, 'shopMembers', 'staff-uid-001'), {
      status: 'suspended', revokedAt: Timestamp.now(),
    });
    await assertSucceeds(suspend.commit());
    const suspendedMember = await assertSucceeds(getDoc(doc(staffDb, 'shopMembers', 'staff-uid-001')));
    assert.equal(suspendedMember.data().status, 'suspended');
    const reactivate = writeBatch(ownerDb);
    reactivate.update(doc(ownerDb, 'shopMembers', 'staff-uid-001'), { status: 'active' });
    await assertSucceeds(reactivate.commit());
    await assertSucceeds(getDoc(doc(staffDb, 'shopMembers', 'staff-uid-001')));
    const revoke = writeBatch(ownerDb);
    revoke.update(doc(ownerDb, 'shopMembers', 'staff-uid-001'), {
      status: 'suspended', revokedAt: Timestamp.now(),
    });
    revoke.delete(doc(ownerDb, 'shopStaffSlots', 'shop-a_1'));
    await assertSucceeds(revoke.commit());
    const revokedMember = await assertSucceeds(getDoc(doc(staffDb, 'shopMembers', 'staff-uid-001')));
    assert.equal(revokedMember.data().status, 'suspended');
  });



  it('allows only the invited Google account to claim one shop license atomically on Spark', async () => {
    const ownerDb = testEnv.authenticatedContext('platform-owner', {
      email: 'painglin102@gmail.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    const email = 'new-shop@example.com';
    const invite = doc(ownerDb, 'pendingOwnerInvites', email);
    const counter = doc(ownerDb, 'platformMeta', 'shopCapacity');
    const expiresAt = futureTimestamp(30);
    await assertSucceeds(setDoc(counter, {
      activeShopCount: 0, updatedAt: serverTimestamp(),
    }));
    await assertSucceeds(setDoc(invite, {
      email, shopName: 'New Hardware', industryType: 'hardware',
      status: 'pending', expiresAt, invitedBy: 'painglin102@gmail.com',
      updatedAt: serverTimestamp(),
    }));

    const wrongDb = testEnv.authenticatedContext('wrong-user', {
      email: 'wrong@example.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    await assertFails(getDoc(doc(wrongDb, 'pendingOwnerInvites', email)));

    const shopUid = 'google-shop-uid';
    const shopDb = testEnv.authenticatedContext(shopUid, {
      email, email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    await assertSucceeds(getDoc(doc(shopDb, 'pendingOwnerInvites', email)));
    await assertSucceeds(getDoc(doc(shopDb, 'platformMeta', 'shopCapacity')));

    const batch = writeBatch(shopDb);
    batch.set(doc(shopDb, 'licenses', shopUid), {
      uid: shopUid, email, shopName: 'New Hardware', industryType: 'hardware',
      status: 'active', plan: 'owner-managed', expiresAt,
      provisionedBy: 'painglin102@gmail.com',
      provisionedAt: serverTimestamp(), updatedAt: serverTimestamp(),
    });
    batch.update(doc(shopDb, 'pendingOwnerInvites', email), {
      status: 'claimed', claimedUid: shopUid, claimedAt: serverTimestamp(),
    });
    batch.update(doc(shopDb, 'platformMeta', 'shopCapacity'), {
      activeShopCount: 1, lastIssuedUid: shopUid, updatedAt: serverTimestamp(),
    });
    await assertSucceeds(batch.commit());
    const license = await assertSucceeds(getDoc(doc(shopDb, 'licenses', shopUid)));
    assert.equal(license.data().shopName, 'New Hardware');
    const capacity = await assertSucceeds(getDoc(doc(ownerDb, 'platformMeta', 'shopCapacity')));
    assert.equal(capacity.data().activeShopCount, 1);
  });

  it('allows an invited Google owner to upgrade their existing pending_payment placeholder', async () => {
    const ownerDb = testEnv.authenticatedContext('platform-owner', {
      email: 'painglin102@gmail.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    const email = 'existing-shop@example.com';
    const shopUid = 'existing-google-shop-uid';
    const expiresAt = futureTimestamp(30);
    await testEnv.withSecurityRulesDisabled(async context => {
      const adminDb = context.firestore();
      await setDoc(doc(adminDb, 'licenses', shopUid), {
        uid: shopUid, email, status: 'pending_payment',
        plan: 'awaiting-owner-approval', createdAt: Timestamp.now(),
      });
    });
    await assertSucceeds(setDoc(doc(ownerDb, 'platformMeta', 'shopCapacity'), {
      activeShopCount: 0, updatedAt: serverTimestamp(),
    }));
    await assertSucceeds(setDoc(doc(ownerDb, 'pendingOwnerInvites', email), {
      email, shopName: 'Existing Hardware', industryType: 'hardware-electrical',
      status: 'pending', expiresAt, invitedBy: 'painglin102@gmail.com',
      updatedAt: serverTimestamp(),
    }));

    const shopDb = testEnv.authenticatedContext(shopUid, {
      email, email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    const batch = writeBatch(shopDb);
    batch.set(doc(shopDb, 'licenses', shopUid), {
      uid: shopUid, email, shopName: 'Existing Hardware',
      industryType: 'hardware-electrical', status: 'active',
      plan: 'owner-managed', expiresAt,
      provisionedBy: 'painglin102@gmail.com',
      provisionedAt: serverTimestamp(), updatedAt: serverTimestamp(),
    }, { merge: true });
    batch.update(doc(shopDb, 'pendingOwnerInvites', email), {
      status: 'claimed', claimedUid: shopUid, claimedAt: serverTimestamp(),
    });
    batch.update(doc(shopDb, 'platformMeta', 'shopCapacity'), {
      activeShopCount: 1, lastIssuedUid: shopUid, updatedAt: serverTimestamp(),
    });
    await assertSucceeds(batch.commit());
    const license = await assertSucceeds(getDoc(doc(shopDb, 'licenses', shopUid)));
    assert.equal(license.data().status, 'active');
    assert.equal(license.data().shopName, 'Existing Hardware');
  });

  it('rejects non-Google accounts and claims without a matching owner invitation', async () => {
    const email = 'approved-shop@example.com';
    const ownerDb = testEnv.authenticatedContext('platform-owner', {
      email: 'painglin102@gmail.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    await assertSucceeds(setDoc(doc(ownerDb, 'platformMeta', 'shopCapacity'), {
      activeShopCount: 0, updatedAt: serverTimestamp(),
    }));
    await assertSucceeds(setDoc(doc(ownerDb, 'pendingOwnerInvites', email), {
      email, shopName: 'Approved Shop', industryType: 'hardware',
      status: 'pending', expiresAt: futureTimestamp(30),
      invitedBy: 'painglin102@gmail.com', updatedAt: serverTimestamp(),
    }));

    const passwordDb = testEnv.authenticatedContext('password-user', {
      email, email_verified: true,
      firebase: { sign_in_provider: 'password' },
    }).firestore();
    await assertFails(getDoc(doc(passwordDb, 'pendingOwnerInvites', email)));

    const otherDb = testEnv.authenticatedContext('other-google-user', {
      email: 'other@example.com', email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    }).firestore();
    await assertFails(getDoc(doc(otherDb, 'pendingOwnerInvites', email)));
  });

});


// Additional release gates: a Platform Owner-approved second Google account must
// join the exact same shop, and Firestore must reject negative stock.
const { test: akReleaseTest } = require("node:test");
akReleaseTest("Platform Owner-approved second Google Gmail joins the same shop as owner", async () => {
  const { initializeTestEnvironment, assertSucceeds, assertFails } = require("@firebase/rules-unit-testing");
  const { doc, setDoc, getDoc, runTransaction, serverTimestamp, Timestamp } = require("firebase/firestore");
  const fs = require("node:fs");
  const path = require("node:path");
  const env = await initializeTestEnvironment({
    projectId: "demo-ak-sale-second-owner-claim",
    firestore: { rules: fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8") }
  });
  try {
    const shopId = "primary-owner-uid";
    const secondEmail = "second.owner@example.com";
    await env.withSecurityRulesDisabled(async (ctx) => {
      const admin = ctx.firestore();
      await setDoc(doc(admin, "licenses", shopId), {
        uid: shopId, email: "primary.owner@example.com", status: "active",
        plan: "owner-managed", expiresAt: Timestamp.fromDate(new Date(Date.now() + 86400000))
      });
      await setDoc(doc(admin, "pendingOwnerInvites", secondEmail), {
        email: secondEmail, primaryEmail: "primary.owner@example.com",
        shopId, primaryOwnerUid: shopId, shopName: "QA Hardware",
        industryType: "hardware", status: "pending-secondary",
        secondaryOwner: true, platformOwnerApproved: true,
        createdByPlatformOwner: "painglin102@gmail.com",
        expiresAt: Timestamp.fromDate(new Date(Date.now() + 86400000)),
        invitedBy: "painglin102@gmail.com", updatedAt: serverTimestamp()
      });
    });
    const secondDb = env.authenticatedContext("second-owner-uid", {
      email: secondEmail, email_verified: true, firebase: { sign_in_provider: "google.com" }
    }).firestore();
    await assertSucceeds(getDoc(doc(secondDb, "licenses", shopId)));
    await assertSucceeds(runTransaction(secondDb, async (tx) => {
      const inviteRef = doc(secondDb, "pendingOwnerInvites", secondEmail);
      const licenseRef = doc(secondDb, "licenses", shopId);
      const memberRef = doc(secondDb, "shopMembers", "second-owner-uid");
      const [invite, license, member] = await Promise.all([
        tx.get(inviteRef), tx.get(licenseRef), tx.get(memberRef)
      ]);
      if (!invite.exists() || !license.exists() || member.exists()) throw new Error("Unexpected QA fixture state");
      tx.set(memberRef, {
        shopId, role: "owner", status: "active", email: secondEmail,
        displayName: "Second Owner", createdBy: shopId,
        createdAt: serverTimestamp(), merchantStaff: false, secondaryOwner: true
      });
      tx.update(inviteRef, {
        status: "claimed-secondary", claimedUid: "second-owner-uid", claimedAt: serverTimestamp()
      });
    }));
    const memberAfter = await getDoc(doc(secondDb, "shopMembers", "second-owner-uid"));
    assert.equal(memberAfter.data().shopId, shopId);
    assert.equal(memberAfter.data().role, "owner");
    const inviteAfter = await getDoc(doc(secondDb, "pendingOwnerInvites", secondEmail));
    assert.equal(inviteAfter.data().status, "claimed-secondary");

    const intruderDb = env.authenticatedContext("intruder-uid", {
      email: "intruder@example.com", email_verified: true, firebase: { sign_in_provider: "google.com" }
    }).firestore();
    await assertFails(setDoc(doc(intruderDb, "shopMembers", "intruder-uid"), {
      shopId, role: "owner", status: "active", email: "intruder@example.com",
      displayName: "Intruder", createdBy: shopId, createdAt: serverTimestamp(),
      merchantStaff: false, secondaryOwner: true
    }));
  } finally {
    await env.cleanup();
  }
});

akReleaseTest("Firestore rejects negative product stock and permits non-negative stock", async () => {
  const { initializeTestEnvironment, assertSucceeds, assertFails } = require("@firebase/rules-unit-testing");
  const { doc, setDoc, Timestamp, serverTimestamp } = require("firebase/firestore");
  const fs = require("node:fs");
  const path = require("node:path");
  const env = await initializeTestEnvironment({
    projectId: "demo-ak-sale-stock-floor",
    firestore: { rules: fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8") }
  });
  try {
    const shopId = "stock-owner-uid";
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "licenses", shopId), {
        uid: shopId, email: "stock.owner@example.com", status: "active",
        plan: "owner-managed", expiresAt: Timestamp.fromDate(new Date(Date.now() + 86400000))
      });
    });
    const db = env.authenticatedContext(shopId, {
      email: "stock.owner@example.com", email_verified: true, firebase: { sign_in_provider: "google.com" }
    }).firestore();
    await assertFails(setDoc(doc(db, "shops", shopId, "pos", "products", "records", "negative-stock"), {
      name: "Negative stock", stock: -1, price: 100, unit: "pcs", createdAt: serverTimestamp()
    }));
    await assertSucceeds(setDoc(doc(db, "shops", shopId, "pos", "products", "records", "valid-stock"), {
      name: "Valid stock", stock: 2, price: 100, unit: "pcs",
      imageUrl: "data:image/jpeg;base64,Zm9v", createdAt: serverTimestamp()
    }));
    await assertFails(setDoc(doc(db, "shops", shopId, "pos", "products", "records", "oversized-image"), {
      name: "Oversized image", stock: 1, imageUrl: "data:image/jpeg;base64," + "A".repeat(170001)
    }));
  } finally {
    await env.cleanup();
  }
});


describe("Sale discount authorization", () => {
  it("cashiers can create ordinary sales but cannot apply bill discounts", async () => {
  const { initializeTestEnvironment, assertSucceeds, assertFails } = require("@firebase/rules-unit-testing");
  const { doc, setDoc, Timestamp, serverTimestamp } = require("firebase/firestore");
  const fs = require("node:fs");
  const path = require("node:path");
  const env = await initializeTestEnvironment({
    projectId: "demo-ak-sale-cashier-discount",
    firestore: { rules: fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8") }
  });
  try {
    const shopId = "discount-shop-owner";
    await env.withSecurityRulesDisabled(async (ctx) => {
      const admin = ctx.firestore();
      await setDoc(doc(admin, "licenses", shopId), {
        uid: shopId, email: "discount.owner@example.com", status: "active",
        plan: "owner-managed", expiresAt: Timestamp.fromDate(new Date(Date.now() + 86400000))
      });
      await setDoc(doc(admin, "shopMembers", "discount-cashier"), {
        shopId, role: "cashier", status: "active", email: "cashier@example.com"
      });
    });
    const cashierDb = env.authenticatedContext("discount-cashier", {
      email: "cashier@example.com", email_verified: true,
      shopId, shopRole: "cashier", firebase: { sign_in_provider: "google.com" }
    }).firestore();
    const salesPath = (id) => doc(cashierDb, "shops", shopId, "pos", "sales", "records", id);
    await assertSucceeds(setDoc(salesPath("regular-sale"), {
      subtotal: 1000, discount: 0, total: 1000, paid: 1000, due: 0,
      createdAt: serverTimestamp()
    }));
    await assertFails(setDoc(salesPath("discounted-sale"), {
      subtotal: 1000, discount: 100, total: 900, paid: 900, due: 0,
      createdAt: serverTimestamp()
    }));
    const ownerDb = env.authenticatedContext(shopId, {
      email: "discount.owner@example.com", email_verified: true,
      firebase: { sign_in_provider: "google.com" }
    }).firestore();
    await assertSucceeds(setDoc(doc(ownerDb, "shops", shopId, "pos", "sales", "records", "manager-discount"), {
      subtotal: 1000, discount: 100, total: 900, paid: 900, due: 0,
      createdAt: serverTimestamp()
    }));
  } finally {
    await env.cleanup();
  }
  });

  it("employees can complete a restricted sale but cannot discount or change protected fields", async () => {
    const { initializeTestEnvironment, assertSucceeds, assertFails } = require("@firebase/rules-unit-testing");
    const { doc, setDoc, updateDoc, Timestamp, serverTimestamp } = require("firebase/firestore");
    const fs = require("node:fs");
    const path = require("node:path");
    const env = await initializeTestEnvironment({
      projectId: "demo-ak-sale-employee-sale",
      firestore: { rules: fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8") }
    });
    try {
      const shopId = "employee-sale-shop";
      await env.withSecurityRulesDisabled(async ctx => {
        const admin = ctx.firestore();
        await setDoc(doc(admin, "licenses", shopId), {
          uid: shopId, email: "employee.owner@example.com", status: "active",
          plan: "owner-managed", expiresAt: Timestamp.fromDate(new Date(Date.now() + 86400000))
        });
        await setDoc(doc(admin, "shopMembers", "employee-user"), {
          shopId, role: "employee", status: "active", merchantStaff: false,
          email: "employee@example.com"
        });
        await setDoc(doc(admin, "shops", shopId, "pos", "products", "records", "product-1"), {
          name: "Test product", sku: "T-1", stock: 5, retail: 1000
        });
      });
      const employeeDb = env.authenticatedContext("employee-user", {
        email: "employee@example.com", email_verified: true, shopId, shopRole: "employee",
        firebase: { sign_in_provider: "google.com" }
      }).firestore();
      const productRef = doc(employeeDb, "shops", shopId, "pos", "products", "records", "product-1");
      const salesRef = (id) => doc(employeeDb, "shops", shopId, "pos", "sales", "records", id);
      const movementRef = doc(employeeDb, "shops", shopId, "pos", "stockMovements", "records", "sale-out-1");
      const auditRef = doc(employeeDb, "shops", shopId, "pos", "auditLogs", "records", "sale-audit-1");
      await assertSucceeds(updateDoc(productRef, { stock: 4 }));
      await assertFails(updateDoc(productRef, { stock: -1 }));
      await assertFails(updateDoc(productRef, { stock: 4, retail: 900 }));
      await assertSucceeds(setDoc(salesRef("employee-sale"), {
        subtotal: 1000, discount: 0, total: 1000, paid: 1000, due: 0,
        createdAt: serverTimestamp(), createdBy: "employee-user"
      }));
      await assertFails(setDoc(salesRef("employee-discount"), {
        subtotal: 1000, discount: 100, total: 900, paid: 900, due: 0,
        createdAt: serverTimestamp()
      }));
      await assertSucceeds(setDoc(movementRef, {
        productId: "product-1", productName: "Test product", type: "SALE_OUT",
        quantity: -1, reason: "Sale", createdAt: serverTimestamp(),
        createdBy: "employee-user", referenceId: "employee-sale", branchId: "MAIN"
      }));
      await assertSucceeds(setDoc(auditRef, {
        action: "sale.create", createdAt: serverTimestamp(), actorUid: "employee-user"
      }));
    } finally {
      await env.cleanup();
    }
  });


  it('allows verified secondary shop owners with owner claims to manage their linked shop data', async () => {
    const { initializeTestEnvironment, assertSucceeds } = require("@firebase/rules-unit-testing");
    const { doc, setDoc, Timestamp } = require("firebase/firestore");
    const fs = require("node:fs");
    const path = require("node:path");
    const env = await initializeTestEnvironment({
      projectId: "demo-ak-sale-secondary-owner-claims",
      firestore: { rules: fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8") }
    });
    try {
      await env.withSecurityRulesDisabled(async ctx => {
        await setDoc(doc(ctx.firestore(), "licenses", "shop-a"), {
          uid: "shop-a", status: "active", expiresAt: Timestamp.fromDate(new Date(Date.now() + 86400000))
        });
      });
      const secondaryOwner = env.authenticatedContext("secondary-owner", {
        email: "secondary@example.com", email_verified: true, shopId: "shop-a", shopRole: "owner",
        firebase: { sign_in_provider: "google.com" }
      }).firestore();
      await assertSucceeds(setDoc(doc(secondaryOwner, "shops", "shop-a", "pos", "products", "records", "p1"), {
        name: "Linked shop product", stock: 4
      }));
      await assertSucceeds(setDoc(doc(secondaryOwner, "shops", "shop-a", "pos", "settings", "records", "shopProfile"), {
        shopName: "Linked shop", address: "", phone: "", themeId: "black-gold",
        currencyCode: "MMK", currencyLocked: false, logoDataUrl: ""
      }));
    } finally {
      await env.cleanup();
    }
  });

  it('restricts saved advertisement drafts to managers and shop owners', async () => {
    const { initializeTestEnvironment, assertSucceeds, assertFails } = require("@firebase/rules-unit-testing");
    const { doc, setDoc, getDoc, updateDoc, deleteDoc, Timestamp } = require("firebase/firestore");
    const fs = require("node:fs");
    const path = require("node:path");
    const env = await initializeTestEnvironment({
      projectId: "demo-ak-sale-ad-campaign-roles",
      firestore: { rules: fs.readFileSync(path.join(__dirname, "../../firestore.rules"), "utf8") }
    });
    try {
      await env.withSecurityRulesDisabled(async ctx => {
        const admin = ctx.firestore();
        await setDoc(doc(admin, "licenses", "shop-a"), {
          uid: "shop-a", status: "active", expiresAt: Timestamp.fromDate(new Date(Date.now() + 86400000))
        });
        await setDoc(doc(admin, "shopMembers", "manager-a"), {
          shopId: "shop-a", role: "manager", status: "active", email: "manager-a@example.com"
        });
        await setDoc(doc(admin, "shopMembers", "cashier-a"), {
          shopId: "shop-a", role: "cashier", status: "active", email: "cashier-a@example.com"
        });
      });
      const manager = env.authenticatedContext("manager-a", {
        email: "manager-a@example.com", email_verified: true
      }).firestore();
      const cashier = env.authenticatedContext("cashier-a", {
        email: "cashier-a@example.com", email_verified: true
      }).firestore();
      const managerAd = doc(manager, "shops", "shop-a", "pos", "adCampaigns", "records", "draft-1");
      const cashierAd = doc(cashier, "shops", "shop-a", "pos", "adCampaigns", "records", "draft-2");
      await assertSucceeds(setDoc(managerAd, { headline: "Seasonal offer", status: "draft" }));
      await assertSucceeds(updateDoc(managerAd, { status: "published" }));
      await assertSucceeds(deleteDoc(managerAd));
      await assertFails(setDoc(cashierAd, { headline: "Not allowed", status: "draft" }));
      await assertFails(getDoc(cashierAd));
    } finally {
      await env.cleanup();
    }
  });

  it('allows an invited secondary owner to claim a linked owner membership atomically', async () => {
    const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
    const { doc, setDoc, getDoc, Timestamp, serverTimestamp, writeBatch } = require('firebase/firestore');
    const fs = require('node:fs');
    const path = require('node:path');
    const env = await initializeTestEnvironment({
      projectId: 'demo-ak-sale-secondary-owner-claim-fixed',
      firestore: { rules: fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8') }
    });
    try {
    const shopId = 'secondary-primary-shop';
    const email = 'secondary.owner@example.com';
    await env.withSecurityRulesDisabled(async ctx => {
      const admin = ctx.firestore();
      await setDoc(doc(admin, 'licenses', shopId), {
        uid: shopId, email: 'primary.owner@example.com', status: 'active',
        expiresAt: futureTimestamp(30), plan: 'owner-managed'
      });
      await setDoc(doc(admin, 'pendingOwnerInvites', email), {
        email, primaryEmail: 'primary.owner@example.com', shopId, primaryOwnerUid: shopId,
        shopName: 'Test Shop', industryType: 'general', status: 'pending-secondary',
        secondaryOwner: true, platformOwnerApproved: true,
        createdByPlatformOwner: 'painglin102@gmail.com',
        expiresAt: futureTimestamp(20), invitedBy: 'painglin102@gmail.com'
      });
    });
    const secondaryDb = env.authenticatedContext('secondary-owner-uid', {
      email, email_verified: true, firebase: { sign_in_provider: 'google.com' }
    }).firestore();
    const batch = writeBatch(secondaryDb);
    batch.set(doc(secondaryDb, 'shopMembers', 'secondary-owner-uid'), {
      shopId, role: 'owner', status: 'active', email,
      createdAt: serverTimestamp(), createdBy: shopId, merchantStaff: false, secondaryOwner: true
    });
    batch.update(doc(secondaryDb, 'pendingOwnerInvites', email), {
      status: 'claimed-secondary', claimedUid: 'secondary-owner-uid', claimedAt: serverTimestamp()
    });
    await assertSucceeds(batch.commit());
    await assertSucceeds(getDoc(doc(secondaryDb, 'shopMembers', 'secondary-owner-uid')));
    await assertSucceeds(getDoc(doc(secondaryDb, 'shops', shopId, 'pos', 'settings', 'records', 'shopProfile')));
    } finally { await env.cleanup(); }
  });

  it('allows active cashiers and employees to read branch selectors but not manage branches', async () => {
    const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
    const { doc, setDoc, getDocs, collection, Timestamp, serverTimestamp } = require('firebase/firestore');
    const fs = require('node:fs');
    const path = require('node:path');
    const env = await initializeTestEnvironment({
      projectId: 'demo-ak-sale-branch-staff-read',
      firestore: { rules: fs.readFileSync(path.join(__dirname, '../../firestore.rules'), 'utf8') }
    });
    try {
    const shopId = 'branch-read-shop';
    await env.withSecurityRulesDisabled(async ctx => {
      const admin = ctx.firestore();
      await setDoc(doc(admin, 'licenses', shopId), {
        uid: shopId, status: 'active', expiresAt: futureTimestamp(30)
      });
      await setDoc(doc(admin, 'shops', shopId, 'branches', 'MAIN'), {
        code: 'MAIN', name: 'Main Shop', address: '', phone: '', status: 'active', isPrimary: true
      });
      for (const [uid, role] of [['branch-cashier','cashier'],['branch-employee','employee']]) {
        await setDoc(doc(admin, 'shopMembers', uid), {
          shopId, role, status: 'active', email: uid+'@example.com', merchantStaff: false
        });
      }
    });
    for (const [uid, role] of [['branch-cashier','cashier'],['branch-employee','employee']]) {
      const db = env.authenticatedContext(uid, {
        email: uid+'@example.com', email_verified: true, shopId, shopRole: role,
        firebase: { sign_in_provider: 'password' }
      }).firestore();
      await assertSucceeds(getDocs(collection(db, 'shops', shopId, 'branches')));
      await assertFails(setDoc(doc(db, 'shops', shopId, 'branches', 'BR-1'), {
        code: 'BR-1', name: 'Branch One', address: '', phone: '', status: 'active',
        isPrimary: false, expiresAt: futureTimestamp(10), createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(), createdBy: uid
      }));
    }
    } finally { await env.cleanup(); }
  });

});
